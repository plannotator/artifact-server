import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {Effect, Redacted, type Schema} from "effect";
import {decodeJwt} from "jose";
import {afterAll, beforeAll, describe, expect, test} from "vitest";
import {z} from "zod";

import type {DirectorySyncReport} from
  "../../src/application/directory-sync.js";
import {
  browserLoginKinds,
  privateTeamBrowserAccess,
} from "../../src/core/browser-access.js";
import {
  KeycloakDirectory,
  keycloakAdminBaseUrl,
} from "../../src/identity/keycloak-directory.js";
import {
  type OidcGroupRoles,
  readOidcGroupsClaim,
} from "../../src/identity/oidc-groups-claim.js";
import {createLocalRuntime} from "../../src/local/create-local-runtime.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type TestInstallation,
} from "../support/runtime-harness.js";

const realmName = "artifact-server-groups";
const administrators = "artifact-admins";
const users = "artifact-users";
const directoryClientId = "artifact-server-directory";
const directoryClientSecret = "keycloak-integration-only-directory-secret";
const unprivilegedClientId = "artifact-server-directory-unprivileged";
const unprivilegedClientSecret = "keycloak-integration-only-unprivileged-secret";
const loginClientId = "artifact-server-groups-login";
const loginClientSecret = "keycloak-integration-only-groups-login-secret";
const password = "keycloak-integration-only-groups-password";
/** More than one admin page, so the sync must page through the group. */
const memberCount = 105;
const groupRoles: OidcGroupRoles = {
  administratorGroups: [administrators],
  claim: "groups",
  memberGroups: [users],
};

const tokenSchema = z.object({access_token: z.string().min(1)});
const passwordTokenSchema = z.object({id_token: z.string().min(1)});
const idListSchema = z.array(z.object({id: z.string(), name: z.string()}));
const clientListSchema = z.array(z.object({clientId: z.string(), id: z.string()}));
const userSchema = z.object({id: z.string()});
const roleSchema = z.object({id: z.string(), name: z.string()});
const memberRowSchema = z.object({
  email: z.string(),
  role: z.string(),
  status: z.string(),
});

interface KeycloakEnvironment {
  readonly adminPassword: string;
  readonly adminUser: string;
  readonly baseUrl: string;
}

describe.sequential("Keycloak directory sync against a real realm", () => {
  let keycloak: KeycloakEnvironment;
  let adminToken: string;
  let issuer: string;
  let installation: TestInstallation;
  const groupIds = new Map<string, string>();
  const userIds = new Map<string, string>();

  beforeAll(async () => {
    keycloak = readKeycloakEnvironment();
    adminToken = await requestAdminToken(keycloak);
    issuer = `${keycloak.baseUrl}/realms/${realmName}`;
    await admin("POST", "/admin/realms", {enabled: true, realm: realmName});
    await createConfidentialClient(directoryClientId, directoryClientSecret);
    await createConfidentialClient(unprivilegedClientId, unprivilegedClientSecret);
    await grantDirectoryRoles(directoryClientId);
    await admin("POST", `/admin/realms/${realmName}/clients`, {
      clientId: loginClientId,
      directAccessGrantsEnabled: true,
      enabled: true,
      protocol: "openid-connect",
      protocolMappers: [{
        config: {
          "access.token.claim": "true",
          "claim.name": "groups",
          "full.path": "false",
          "id.token.claim": "true",
          "userinfo.token.claim": "true",
        },
        name: "groups",
        protocol: "openid-connect",
        protocolMapper: "oidc-group-membership-mapper",
      }],
      publicClient: false,
      secret: loginClientSecret,
      serviceAccountsEnabled: false,
      standardFlowEnabled: false,
    });
    await Promise.all([administrators, users].map(createGroup));
    // One at a time: the development realm's database serializes writes.
    const people: readonly (() => Promise<void>)[] = [
      () => createUser("ada", {firstName: "Ada", lastName: "Lovelace"}, [administrators, users]),
      ...Array.from(
        {length: memberCount},
        (_, index) => () => createUser(`user${String(index).padStart(3, "0")}`, {}, [users]),
      ),
      () => createUser("carol", {emailVerified: false}, [users]),
      () => createUser("dave", {enabled: false}, [users]),
    ];
    await people.reduce(
      (previous, create) => previous.then(create),
      Promise.resolve(),
    );
    installation = await createTestInstallation();
  });

  afterAll(async () => {
    if (installation !== undefined) await removeTestInstallation(installation);
  });

  test("a group membership mapper without the full path names groups as the policy expects", async () => {
    const response = await fetch(`${issuer}/protocol/openid-connect/token`, {
      body: new URLSearchParams({
        client_id: loginClientId,
        client_secret: loginClientSecret,
        grant_type: "password",
        password,
        scope: "openid email profile",
        username: "ada",
      }),
      headers: {"Content-Type": "application/x-www-form-urlencoded"},
      method: "POST",
    });
    expect(response.status).toBe(200);
    const idToken = passwordTokenSchema.parse(await response.json()).id_token;
    const groups = await Effect.runPromise(
      readOidcGroupsClaim(decodeJwt(idToken), groupRoles.claim),
    );
    expect([...(groups ?? [])].toSorted()).toEqual([administrators, users]);
  });

  test("a client with only view-users and query-groups admits every eligible member across pages", async () => {
    expect(await sync()).toEqual(report({
      admitted: memberCount + 1,
      directoryUsers: memberCount + 3,
      skipped: 2,
    }));
    const rows = members();
    expect(rows).toHaveLength(memberCount + 1);
    expect(rows.find(({email}) => email === "ada@example.test"))
      .toEqual({email: "ada@example.test", role: "administrator", status: "active"});
    expect(rows.filter(({role}) => role === "member")).toHaveLength(memberCount);
    expect(rows.map(({email}) => email)).not.toContain("carol@example.test");
    expect(rows.map(({email}) => email)).not.toContain("dave@example.test");
  });

  test("leaving a group in Keycloak deactivates that member at the next pass", async () => {
    await admin(
      "DELETE",
      `/admin/realms/${realmName}/users/${userId("user000")}/groups/${groupId(users)}`,
    );
    expect(await sync()).toEqual(report({
      deactivated: 1,
      directoryUsers: memberCount + 2,
      skipped: 2,
      unchanged: memberCount,
    }));
    expect(members().find(({email}) => email === "user000@example.test"))
      .toMatchObject({status: "inactive"});
  });

  test("a client without the realm-management roles or a missing group changes nothing", async () => {
    const before = members();
    await expect(sync(unprivilegedClientId, unprivilegedClientSecret))
      .rejects.toThrow("HTTP 403");
    expect(members()).toEqual(before);
    await expect(sync(directoryClientId, directoryClientSecret, {
      ...groupRoles,
      memberGroups: ["artifact-missing"],
    })).rejects.toThrow("The Keycloak group artifact-missing does not exist.");
    expect(members()).toEqual(before);
  });

  async function sync(
    clientId = directoryClientId,
    clientSecret = directoryClientSecret,
    policy: OidcGroupRoles = groupRoles,
  ): Promise<DirectorySyncReport> {
    const runtime = await createLocalRuntime({
      apiToken: installation.apiToken,
      browserAccess: privateTeamBrowserAccess(browserLoginKinds.oidc),
      contentDomain: "localhost",
      dataDirectory: installation.dataDirectory,
      groupRolePolicy: policy,
    });
    try {
      const adminBaseUrl = keycloakAdminBaseUrl(issuer);
      if (adminBaseUrl === null) throw new Error("The realm issuer has no admin base.");
      return await runtime.syncDirectory(new KeycloakDirectory({
        adminBaseUrl,
        clientId,
        clientSecret: Redacted.make(clientSecret),
        issuer,
      }), policy);
    } finally {
      await runtime.close();
    }
  }

  function members(): readonly z.infer<typeof memberRowSchema>[] {
    const database = new DatabaseSync(
      path.join(installation.dataDirectory, "artifact-server.db"),
      {readOnly: true},
    );
    try {
      return database
        .prepare("SELECT email, role, status FROM installation_members ORDER BY email")
        .all()
        .map((row) => memberRowSchema.parse(row));
    } finally {
      database.close();
    }
  }

  async function createConfidentialClient(clientId: string, secret: string) {
    await admin("POST", `/admin/realms/${realmName}/clients`, {
      clientId,
      directAccessGrantsEnabled: false,
      enabled: true,
      protocol: "openid-connect",
      publicClient: false,
      secret,
      serviceAccountsEnabled: true,
      standardFlowEnabled: false,
    });
  }

  /** Give one client's service account only view-users and query-groups. */
  async function grantDirectoryRoles(clientId: string) {
    const client = await clientInternalId(clientId);
    const serviceAccount = userSchema.parse(await (await admin(
      "GET",
      `/admin/realms/${realmName}/clients/${client}/service-account-user`,
    )).json());
    const realmManagement = await clientInternalId("realm-management");
    const roles = await Promise.all(["view-users", "query-groups"].map(
      async (name) => roleSchema.parse(await (await admin(
        "GET",
        `/admin/realms/${realmName}/clients/${realmManagement}/roles/${name}`,
      )).json()),
    ));
    await admin(
      "POST",
      `/admin/realms/${realmName}/users/${serviceAccount.id}/role-mappings/clients/${realmManagement}`,
      roles,
    );
  }

  async function clientInternalId(clientId: string): Promise<string> {
    const found = clientListSchema.parse(await (await admin(
      "GET",
      `/admin/realms/${realmName}/clients?clientId=${encodeURIComponent(clientId)}`,
    )).json()).find((client) => client.clientId === clientId);
    if (found === undefined) throw new Error(`Keycloak has no client ${clientId}.`);
    return found.id;
  }

  async function createUser(
    username: string,
    overrides: {
      readonly emailVerified?: boolean;
      readonly enabled?: boolean;
      readonly firstName?: string;
      readonly lastName?: string;
    },
    groups: readonly string[],
  ) {
    // Only Ada signs in; hashing a password for every bulk user would only
    // slow the setup past the administrator token's lifetime.
    const created = await admin("POST", `/admin/realms/${realmName}/users`, {
      credentials: username === "ada"
        ? [{temporary: false, type: "password", value: password}]
        : [],
      email: `${username}@example.test`,
      emailVerified: overrides.emailVerified ?? true,
      enabled: overrides.enabled ?? true,
      firstName: overrides.firstName ?? username,
      lastName: overrides.lastName ?? "Example",
      username,
    });
    const id = created.headers.get("location")?.split("/").pop();
    if (id === undefined || id === "") {
      throw new Error("Keycloak created a user without a usable location.");
    }
    userIds.set(username, id);
    await Promise.all(groups.map((group) => admin(
      "PUT",
      `/admin/realms/${realmName}/users/${id}/groups/${groupId(group)}`,
    )));
  }

  async function createGroup(name: string) {
    await admin("POST", `/admin/realms/${realmName}/groups`, {name});
    const found = idListSchema.parse(await (await admin(
      "GET",
      `/admin/realms/${realmName}/groups?search=${encodeURIComponent(name)}&exact=true`,
    )).json()).find((group) => group.name === name);
    if (found === undefined) throw new Error(`Keycloak lost the group ${name}.`);
    groupIds.set(name, found.id);
  }

  function groupId(name: string): string {
    const id = groupIds.get(name);
    if (id === undefined) throw new Error(`No group ${name} was created.`);
    return id;
  }

  function userId(name: string): string {
    const id = userIds.get(name);
    if (id === undefined) throw new Error(`No user ${name} was created.`);
    return id;
  }

  async function admin(
    method: string,
    resourcePath: string,
    body?: Schema.Json,
  ): Promise<Response> {
    const init: RequestInit = {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      method,
    };
    const response = await fetch(
      `${keycloak.baseUrl}${resourcePath}`,
      body === undefined ? init : {...init, body: JSON.stringify(body)},
    );
    if (!response.ok) {
      throw new Error(
        `Keycloak refused ${method} ${resourcePath}: HTTP ${response.status} ${await response.text()}`,
      );
    }
    return response;
  }
});

function report(changes: Partial<DirectorySyncReport>): DirectorySyncReport {
  return {
    groups: 2,
    directoryUsers: 0,
    admitted: 0,
    reactivated: 0,
    roleChanged: 0,
    deactivated: 0,
    retained: 0,
    unchanged: 0,
    skipped: 0,
    ...changes,
  };
}

function readKeycloakEnvironment(): KeycloakEnvironment {
  const adminPassword = process.env["ARTIFACT_SERVER_TEST_KEYCLOAK_ADMIN_PASSWORD"];
  const adminUser = process.env["ARTIFACT_SERVER_TEST_KEYCLOAK_ADMIN_USER"];
  const baseUrl = process.env["ARTIFACT_SERVER_TEST_KEYCLOAK_URL"];
  if (
    adminPassword === undefined || adminUser === undefined || baseUrl === undefined
  ) {
    throw new Error("Run this test through pnpm test:oidc.");
  }
  return {adminPassword, adminUser, baseUrl};
}

async function requestAdminToken(environment: KeycloakEnvironment): Promise<string> {
  const response = await fetch(
    `${environment.baseUrl}/realms/master/protocol/openid-connect/token`,
    {
      body: new URLSearchParams({
        client_id: "admin-cli",
        grant_type: "password",
        password: environment.adminPassword,
        username: environment.adminUser,
      }),
      headers: {"Content-Type": "application/x-www-form-urlencoded"},
      method: "POST",
    },
  );
  if (!response.ok) {
    throw new Error(`Keycloak refused the administrator token: HTTP ${response.status}`);
  }
  return tokenSchema.parse(await response.json()).access_token;
}
