import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {loadOidcConfiguration} from "../../src/cli/oidc-configuration.js";
import {createOidcIdentityProvider} from
  "../../src/identity/oidc-identity-provider.js";
import type {OidcGroupRoles} from "../../src/identity/oidc-groups-claim.js";
import {
  browserLoginKinds,
  privateTeamBrowserAccess,
} from "../../src/core/browser-access.js";
import {
  createTestInstallation,
  removeTestInstallation,
  reserveLoopbackPort,
  startTestServer,
  type RunningTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";
import {
  startStubOidcLogin,
  startStubOidcProvider,
  type RunningStubOidcProvider,
} from "../support/stub-oidc-provider.js";

const bootstrapEmail = "administrator@example.test";
const groupRoles: OidcGroupRoles = {
  administratorGroups: ["artifact-admins"],
  claim: "roles",
  memberGroups: ["artifact-users"],
};
const sessionResponseSchema = z.object({
  principal: z.object({
    id: z.string(),
    membershipRole: z.enum(["administrator", "member"]),
  }),
});
const failureSchema = z.object({
  error: z.object({code: z.string(), message: z.string()}),
});
const memberRowSchema = z.object({
  email: z.string(),
  id: z.string(),
  role: z.string(),
  status: z.string(),
});
const memberListSchema = z.object({
  members: z.array(z.object({
    displayName: z.string(),
    email: z.string(),
    id: z.string(),
    role: z.string(),
    status: z.string(),
  })),
  membershipSource: z.enum(["administrators", "issuer-groups"]),
});

type MemberRow = z.infer<typeof memberRowSchema>;

/** One browser sign-in's application cookies. */
interface SignedIn {
  readonly csrf: string;
  readonly header: string;
}

describe("generic OIDC browser login with issuer group roles", () => {
  let installation: TestInstallation;
  let provider: RunningStubOidcProvider;
  let server: RunningTestServer;

  beforeEach(async () => {
    installation = await createTestInstallation();
    provider = await startStubOidcProvider({
      clientId: "artifact-server-oidc-groups",
    });
    provider.claims.groupsClaim = groupRoles.claim;
    provider.claims.emailVerified = true;
    const port = await reserveLoopbackPort();
    const applicationOrigin = `http://127.0.0.1:${port}`;
    server = await startTestServer(installation, {
      applicationOrigin,
      bootstrapAdministratorEmail: bootstrapEmail,
      browserAccess: privateTeamBrowserAccess(browserLoginKinds.oidc),
      groupRolePolicy: groupRoles,
      interactiveIdentityProvider: createOidcIdentityProvider({
        applicationOrigin,
        clientId: provider.clientId,
        clientSecret: null,
        groupRoles,
        issuer: provider.issuer,
        scopes: "openid email profile",
      }),
      port,
    });
  });

  afterEach(async () => {
    await server.stop();
    await provider.stop();
    await removeTestInstallation(installation);
  });

  test("AUTH-040-B: issuer groups admit people with their role, every sign-in re-applies it, and a returner is restored", async () => {
    const adaFirst = await signInAs("ada", ["artifact-admins", "artifact-users"]);
    expect(await sessionRole(adaFirst)).toBe("administrator");
    expect(await sessionRole(await signInAs("grace", ["artifact-users", "sales"])))
      .toBe("member");

    // Grace joins the administrator group; then Ada leaves it. Her next
    // sign-in demotes her, and the session she already holds follows.
    expect(await sessionRole(await signInAs("grace", ["artifact-admins"])))
      .toBe("administrator");
    expect(await sessionRole(await signInAs("ada", ["artifact-users"])))
      .toBe("member");
    expect(await sessionRole(adaFirst)).toBe("member");

    // Ada leaves every group, then rejoins: the same member returns.
    const [adaBefore] = members(installation);
    expect((await completeLoginAs("ada", ["sales"])).status).toBe(403);
    expect(memberByEmail(installation, "ada@example.test").status).toBe("inactive");
    expect(await sessionRole(await signInAs("ada", ["artifact-admins"])))
      .toBe("administrator");
    expect(members(installation)).toEqual([
      {...adaBefore, role: "administrator", status: "active"},
      {
        email: "grace@example.test",
        id: memberByEmail(installation, "grace@example.test").id,
        role: "administrator",
        status: "active",
      },
    ]);
  });

  test("AUTH-040-F: a person outside the groups or without an asserted verified email is refused, an outsider is deactivated and signed out, and a malformed claim fails", async () => {
    await signInAs("ada", ["artifact-admins"]);
    const session = await signInAs("grace", ["artifact-users"]);
    expect(await sessionRole(session)).toBe("member");

    const refused = await completeLoginAs("grace", ["sales"]);
    expect(refused.status).toBe(403);
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(failureSchema.parse(await refused.json()).error).toEqual({
      code: "IDENTITY_ADMISSION_DENIED",
      message: "This person is not in a group admitted to the Artifact Server.",
    });
    expect(memberByEmail(installation, "grace@example.test"))
      .toMatchObject({role: "member", status: "inactive"});
    const revoked = await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: session.header},
    });
    expect(revoked.status).toBe(401);

    // The bootstrap email admits no one outside the groups.
    expect((await completeLoginAs("administrator", ["sales"])).status).toBe(403);

    // Admission through groups needs email_verified asserted exactly true,
    // as automatic admission does; an absent or false claim admits no one.
    provider.claims.emailVerified = null;
    const unasserted = await completeLoginAs("hedy", ["artifact-users"]);
    expect(unasserted.status).toBe(403);
    expect(failureSchema.parse(await unasserted.json()).error.message).toBe(
      "The login provider did not assert this person's email address as verified, so they cannot be admitted.",
    );
    provider.claims.emailVerified = true;

    // A claim in any shape but a list of names is a provider failure.
    const malformed = await completeLoginAs("hedy", "artifact-admins");
    expect(malformed.status).toBe(502);
    expect(malformed.headers.getSetCookie()).toEqual([]);
    expect(failureSchema.parse(await malformed.json()).error.code)
      .toBe("IDENTITY_PROVIDER_FAILURE");
    expect(members(installation).map(({email}) => email)).toEqual([
      "ada@example.test",
      "grace@example.test",
    ]);
  });

  test("AUTH-041-B: a sign-in without the groups claim leaves an active member's role and status unchanged", async () => {
    await signInAs("ada", ["artifact-admins"]);
    await signInAs("grace", ["artifact-users"]);
    const before = members(installation);

    const grace = await signInAs("grace", null);
    expect(await sessionRole(grace)).toBe("member");
    const ada = await signInAs("ada", null);
    expect(await sessionRole(ada)).toBe("administrator");
    expect(members(installation)).toEqual(before);
  });

  test("AUTH-041-F: a sign-in without the groups claim admits no one and restores no one", async () => {
    // Nobody is admitted yet: the bootstrap email alone admits no one.
    const empty = await completeLoginAs("administrator", null);
    expect(empty.status).toBe(403);
    expect(failureSchema.parse(await empty.json()).error).toEqual({
      code: "IDENTITY_ADMISSION_DENIED",
      message:
        "The login provider did not report this person's groups, so they cannot be admitted.",
    });
    expect(members(installation)).toEqual([]);

    await signInAs("ada", ["artifact-admins"]);
    await signInAs("grace", ["artifact-users"]);
    expect((await completeLoginAs("grace", ["sales"])).status).toBe(403);
    const before = members(installation);

    expect((await completeLoginAs("grace", null)).status).toBe(403);
    expect((await completeLoginAs("hedy", null)).status).toBe(403);
    expect(members(installation)).toEqual(before);
    expect(memberByEmail(installation, "grace@example.test").status)
      .toBe("inactive");
  });

  test("AUTH-042-B: group mapping never demotes or deactivates the last active administrator", async () => {
    const ada = await signInAs("ada", ["artifact-admins"]);
    await signInAs("grace", ["artifact-users"]);

    // Ada is the only administrator: her groups would demote her, then
    // remove her, and both times she stays an active administrator.
    expect(await sessionRole(await signInAs("ada", ["artifact-users"])))
      .toBe("administrator");
    expect(await sessionRole(await signInAs("ada", ["sales"])))
      .toBe("administrator");
    expect(await sessionRole(ada)).toBe("administrator");
    expect(memberByEmail(installation, "ada@example.test"))
      .toMatchObject({role: "administrator", status: "active"});

    // Once Grace's groups make her an administrator, Ada's next sign-in
    // applies her groups.
    expect(await sessionRole(await signInAs("grace", ["artifact-admins"])))
      .toBe("administrator");
    expect((await completeLoginAs("ada", ["sales"])).status).toBe(403);
    expect(memberByEmail(installation, "ada@example.test"))
      .toMatchObject({role: "administrator", status: "inactive"});
    expect((await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: ada.header},
    })).status).toBe(401);
  });

  test("AUTH-043-B: the member list says the issuer's groups decide, and administrators can still rename and deactivate", async () => {
    const ada = await signInAs("ada", ["artifact-admins"]);
    const grace = await signInAs("grace", ["artifact-users"]);
    const listed = memberListSchema.parse(await (await fetch(
      `${server.baseUrl}/api/v1/members`,
      {headers: {Cookie: ada.header}},
    )).json());
    expect(listed.membershipSource).toBe("issuer-groups");
    const graceId = memberByEmail(installation, "grace@example.test").id;

    const renamed = await fetch(`${server.baseUrl}/api/v1/members/${graceId}`, {
      body: JSON.stringify({displayName: "Grace Hopper"}),
      headers: mutationHeaders(ada),
      method: "PATCH",
    });
    expect(renamed.status).toBe(200);

    // Deactivation ends access at once; while her groups still admit her,
    // her next sign-in restores the same member.
    const deactivated = await fetch(
      `${server.baseUrl}/api/v1/members/${graceId}/deactivate`,
      {headers: mutationHeaders(ada), method: "POST"},
    );
    expect(deactivated.status).toBe(200);
    expect((await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: grace.header},
    })).status).toBe(401);
    expect(await sessionRole(await signInAs("grace", ["artifact-users"])))
      .toBe("member");
    expect(memberByEmail(installation, "grace@example.test"))
      .toEqual({
        email: "grace@example.test",
        id: graceId,
        role: "member",
        status: "active",
      });
  });

  test("AUTH-043-F: manual admission, role changes, reactivation, and automatic admission are refused while the issuer's groups decide", async () => {
    // Automatic admission beside group roles is refused at startup.
    const configured = {
      ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL: bootstrapEmail,
      ARTIFACT_SERVER_OIDC_CLIENT_ID: "artifact-server",
      ARTIFACT_SERVER_OIDC_ISSUER: "https://idp.example.test/realms/main",
      ARTIFACT_SERVER_OIDC_MEMBER_GROUPS: "artifact-users",
      ARTIFACT_SERVER_ORIGIN: "https://artifacts.example.test",
    };
    await Promise.all([
      {ARTIFACT_SERVER_OIDC_AUTO_ADMIT: "true"},
      {ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS: "example.test"},
    ].map((admission) =>
      expect(loadOidcConfiguration({...configured, ...admission}))
        .rejects.toThrow("the identity provider's groups decide who is admitted")
    ));
    await expect(loadOidcConfiguration({
      ...configured,
      ARTIFACT_SERVER_OIDC_AUTO_ADMIT: "false",
    })).resolves.toMatchObject({groupRoles: {memberGroups: ["artifact-users"]}});

    const ada = await signInAs("ada", ["artifact-admins"]);
    await signInAs("grace", ["artifact-users"]);
    await signInAs("hedy", ["artifact-users"]);
    const graceId = memberByEmail(installation, "grace@example.test").id;
    const hedyId = memberByEmail(installation, "hedy@example.test").id;
    expect((await fetch(`${server.baseUrl}/api/v1/members/${hedyId}/deactivate`, {
      headers: mutationHeaders(ada),
      method: "POST",
    })).status).toBe(200);
    const before = members(installation);

    const admitted = await fetch(`${server.baseUrl}/api/v1/members`, {
      body: JSON.stringify({
        displayName: "Outsider",
        email: "outsider@example.test",
        role: "administrator",
      }),
      headers: mutationHeaders(ada),
      method: "POST",
    });
    expect(admitted.status).toBe(409);
    expect(failureSchema.parse(await admitted.json()).error).toEqual({
      code: "IDENTITY_CONFLICT",
      message: "Admission follows the identity provider's groups on this installation.",
    });

    const promoted = await fetch(`${server.baseUrl}/api/v1/members/${graceId}/role`, {
      body: JSON.stringify({role: "administrator"}),
      headers: mutationHeaders(ada),
      method: "POST",
    });
    expect(promoted.status).toBe(409);
    expect(failureSchema.parse(await promoted.json()).error.message)
      .toBe("A member's role follows the identity provider's groups on this installation.");

    const reactivated = await fetch(
      `${server.baseUrl}/api/v1/members/${hedyId}/activate`,
      {headers: mutationHeaders(ada), method: "POST"},
    );
    expect(reactivated.status).toBe(409);
    expect(failureSchema.parse(await reactivated.json()).error.message)
      .toBe("Reactivation follows the identity provider's groups on this installation.");
    expect(members(installation)).toEqual(before);
  });

  async function completeLoginAs(
    name: string,
    groups: readonly string[] | string | null,
  ): Promise<Response> {
    provider.claims.email = `${name}@example.test`;
    provider.claims.subject = `subject-${name}`;
    provider.claims.groups = groups;
    const authorization = await startStubOidcLogin(server.baseUrl);
    return fetch(authorization.callbackUrl, {
      headers: {Cookie: authorization.handshakeCookie},
      redirect: "manual",
    });
  }

  /** Complete one sign-in and return the application cookies it issued. */
  async function signInAs(
    name: string,
    groups: readonly string[] | null,
  ): Promise<SignedIn> {
    const completed = await completeLoginAs(name, groups);
    expect(completed.status).toBe(303);
    const pairs = completed.headers.getSetCookie()
      .map((value) => value.split(";", 1)[0] ?? "")
      .filter((pair) =>
        pair.startsWith("artifact_session=") || pair.startsWith("artifact_csrf=")
      );
    expect(pairs).toHaveLength(2);
    const csrfPair = pairs.find((pair) => pair.startsWith("artifact_csrf=")) ?? "";
    return {
      csrf: csrfPair.slice(csrfPair.indexOf("=") + 1),
      header: pairs.join("; "),
    };
  }

  async function sessionRole(signedIn: SignedIn): Promise<string> {
    const session = await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: signedIn.header},
    });
    expect(session.status).toBe(200);
    return sessionResponseSchema.parse(await session.json())
      .principal.membershipRole;
  }

  function mutationHeaders(signedIn: SignedIn): Headers {
    return new Headers({
      "Content-Type": "application/json",
      Cookie: signedIn.header,
      Origin: server.baseUrl,
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "X-CSRF-Token": signedIn.csrf,
    });
  }
});

function memberByEmail(installation: TestInstallation, email: string): MemberRow {
  const member = members(installation).find((row) => row.email === email);
  if (member === undefined) throw new Error(`No member has ${email}.`);
  return member;
}

function members(installation: TestInstallation): readonly MemberRow[] {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
    {readOnly: true},
  );
  try {
    return database
      .prepare(
        "SELECT email, id, role, status FROM installation_members ORDER BY email",
      )
      .all()
      .map((row) => memberRowSchema.parse(row));
  } finally {
    database.close();
  }
}
