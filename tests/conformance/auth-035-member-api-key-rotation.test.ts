import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {Effect, Redacted} from "effect";
import {z} from "zod";

import type {BearerCredentialVerifier} from "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import {MutableClock, signInAdministrator} from "../support/agent-dispatch.js";
import {
  insertMemberSession,
  setMemberStatusInStorage,
} from "../support/member-session.js";
import {
  createTestInstallation,
  type RunningTestServer,
  type TestInstallation,
  removeTestInstallation,
  startTestServer,
} from "../support/runtime-harness.js";

const apiKeySchema = z.object({
  authorizedByPrincipalId: z.string(),
  capabilities: z.array(z.string()),
  expiresAt: z.string(),
  id: z.string(),
  name: z.string(),
  principalId: z.string(),
  principalKind: z.enum(["human", "service"]),
  revokedAt: z.string().nullable(),
  rotatedFromId: z.string().nullable(),
});
const issuedKeySchema = z.object({
  apiKey: apiKeySchema,
  token: z.string().startsWith("as_key_"),
});
const apiKeyListSchema = z.object({apiKeys: z.array(apiKeySchema)});
const sessionSchema = z.object({
  principal: z.object({id: z.string(), installationId: z.string()}),
});
const errorSchema = z.object({
  error: z.object({code: z.string(), message: z.string()}),
});

/** A browser session or a bearer credential presented to the HTTP API. */
type Caller =
  | {readonly cookies: {readonly csrf: string; readonly header: string}}
  | {readonly token: string};

const oidcBearerToken = "external-oidc-access-token-for-a-member";

describe("member API-key self-rotation", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let clock: MutableClock;
  let externalPrincipal: Principal | null;

  beforeEach(async () => {
    installation = await createTestInstallation();
    clock = new MutableClock("2026-09-01T08:00:00.000Z");
    externalPrincipal = null;
    // Stands in for an OAuth or OIDC access token that resolves to a person:
    // a direct human principal that did not come from a browser session.
    const externalApiBearerVerifier: BearerCredentialVerifier = {
      verify: (credential) => {
        const principal = externalPrincipal;
        return principal !== null &&
            Redacted.value(credential) === oidcBearerToken
          ? Effect.succeed(principal)
          : Effect.fail(new AuthenticationRequired({
            message: "The external access token is invalid.",
          }));
      },
    };
    server = await startTestServer(installation, {
      clock,
      externalApiBearerVerifier,
    });
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("AUTH-035-B: a signed-in member lists and rotates only their own API keys while administrators keep the full inventory", async () => {
    const administrator = await signInAdministrator(server, installation);
    const administratorId = await sessionPrincipalId({cookies: administrator});
    const adaId = await admitMember(administrator, "Ada", "ada@example.test");
    const graceId = await admitMember(administrator, "Grace", "grace@example.test");

    const adaPrimary = await issueKey(administrator, {
      capabilities: ["artifact:read", "comment:write"],
      memberId: adaId,
      name: "Ada laptop",
    });
    const adaSecondary = await issueKey(administrator, {
      memberId: adaId,
      name: "Ada CI",
    });
    const graceKey = await issueKey(administrator, {
      memberId: graceId,
      name: "Grace laptop",
    });
    const serviceKey = await issueKey(administrator, {name: "Release bot"});

    const ada = {cookies: insertMemberSession(installation, adaId)};
    expect(keyIds(await listKeys(ada))).toEqual(
      [adaPrimary.apiKey.id, adaSecondary.apiKey.id].toSorted(),
    );

    const rotation = await rotate(ada, adaPrimary.apiKey.id);
    expect(rotation.status).toBe(201);
    const rotated = issuedKeySchema.parse(await rotation.json());
    expect(rotated.token).not.toBe(adaPrimary.token);
    expect(rotated.apiKey).toMatchObject({
      authorizedByPrincipalId: administratorId,
      capabilities: adaPrimary.apiKey.capabilities,
      expiresAt: adaPrimary.apiKey.expiresAt,
      name: "Ada laptop",
      principalId: adaId,
      principalKind: "human",
      revokedAt: null,
      rotatedFromId: adaPrimary.apiKey.id,
    });
    expect(await artifactListStatus(adaPrimary.token)).toBe(401);
    expect(await artifactListStatus(rotated.token)).toBe(200);

    const adaAfter = await listKeys(ada);
    expect(keyIds(adaAfter)).toEqual([
      adaPrimary.apiKey.id,
      adaSecondary.apiKey.id,
      rotated.apiKey.id,
    ].toSorted());
    expect(adaAfter.find(({id}) => id === adaPrimary.apiKey.id)?.revokedAt)
      .not.toBeNull();

    // Administrators still see every key and still rotate any active key.
    const administratorKeys = await listKeys({cookies: administrator});
    expect(keyIds(administratorKeys)).toEqual([
      adaPrimary.apiKey.id,
      adaSecondary.apiKey.id,
      graceKey.apiKey.id,
      rotated.apiKey.id,
      serviceKey.apiKey.id,
    ].toSorted());
    const administratorRotation = await rotate(
      {cookies: administrator},
      serviceKey.apiKey.id,
    );
    expect(administratorRotation.status).toBe(201);
    expect(issuedKeySchema.parse(await administratorRotation.json()).apiKey)
      .toMatchObject({
        principalId: serviceKey.apiKey.principalId,
        principalKind: "service",
        rotatedFromId: serviceKey.apiKey.id,
      });
  });

  test("AUTH-035-F: members cannot rotate other keys, stale or delegated credentials, or issue and revoke, and API-key or bearer callers cannot self-rotate", async () => {
    const administrator = await signInAdministrator(server, installation);
    const adaId = await admitMember(administrator, "Ada", "ada@example.test");
    const graceId = await admitMember(administrator, "Grace", "grace@example.test");
    const adaKey = await issueKey(administrator, {memberId: adaId, name: "Ada laptop"});
    const adaRevoked = await issueKey(administrator, {memberId: adaId, name: "Ada old"});
    const adaExpiring = await issueKey(administrator, {
      expiresAt: new Date(clock.now().getTime() + 60 * 60 * 1_000).toISOString(),
      memberId: adaId,
      name: "Ada expiring",
    });
    const graceKey = await issueKey(administrator, {memberId: graceId, name: "Grace laptop"});
    const serviceKey = await issueKey(administrator, {name: "Release bot"});
    expect((await fetch(
      `${server.baseUrl}/api/v1/api-keys/${adaRevoked.apiKey.id}/revoke`,
      {headers: browserHeaders(administrator), method: "POST"},
    )).status).toBe(200);

    const ada = {cookies: insertMemberSession(installation, adaId)};

    // Another member's key and a service key look exactly like unknown keys.
    const hiddenKeys = [graceKey.apiKey.id, serviceKey.apiKey.id, "key_unknown"];
    expect(await Promise.all(hiddenKeys.map(async (keyId) => {
      const refused = await rotate(ada, keyId);
      return {message: (await errorBody(refused)).message, status: refused.status};
    }))).toEqual(hiddenKeys.map(() => ({
      message: "The API key does not exist.",
      status: 404,
    })));
    expect(await artifactListStatus(graceKey.token)).toBe(200);
    expect(await artifactListStatus(serviceKey.token)).toBe(200);

    expect((await rotate(ada, adaRevoked.apiKey.id)).status).toBe(409);
    clock.advance(2 * 60 * 60 * 1_000);
    const expired = await rotate(ada, adaExpiring.apiKey.id);
    expect(expired.status).toBe(409);
    expect((await errorBody(expired)).message)
      .toBe("A revoked or expired API key cannot be rotated.");

    // Issuing and revoking stay administrator-only, even for the member's own key.
    const issued = await fetch(`${server.baseUrl}/api/v1/api-keys`, {
      body: JSON.stringify({
        capabilities: ["artifact:read"],
        expiresAt: "2099-01-01T00:00:00.000Z",
        memberId: adaId,
        name: "Self-issued",
      }),
      headers: browserHeaders(ada.cookies),
      method: "POST",
    });
    expect(issued.status).toBe(403);
    expect((await fetch(
      `${server.baseUrl}/api/v1/api-keys/${adaKey.apiKey.id}/revoke`,
      {headers: browserHeaders(ada.cookies), method: "POST"},
    )).status).toBe(403);

    // A key authenticating as its owner can neither list nor replace itself,
    // and an OAuth or OIDC bearer for the same person is refused the same way.
    const adaSession = sessionSchema.parse(await (await fetch(
      `${server.baseUrl}/api/v1/session`,
      {headers: {Cookie: ada.cookies.header}},
    )).json()).principal;
    externalPrincipal = {
      authorizedByPrincipalId: null,
      capabilities: [],
      displayName: "Ada",
      id: adaId,
      installationId: adaSession.installationId,
      kind: "human",
      membershipRole: "member",
    };
    // Service keys and the installation token are refused as well.
    const bearerTokens = [
      adaKey.token,
      oidcBearerToken,
      serviceKey.token,
      installation.apiToken,
    ];
    expect(await Promise.all(bearerTokens.map(async (token) => {
      const listed = await fetch(`${server.baseUrl}/api/v1/api-keys`, {
        headers: {Authorization: `Bearer ${token}`},
      });
      const rotation = await rotate({token}, adaKey.apiKey.id);
      return {
        code: (await errorBody(rotation)).code,
        listed: listed.status,
        rotated: rotation.status,
      };
    }))).toEqual(bearerTokens.map(() => ({
      code: "AUTHORIZATION_DENIED",
      listed: 403,
      rotated: 403,
    })));
    expect((await fetch(
      `${server.baseUrl}/api/v1/api-keys/${adaKey.apiKey.id}/rotate`,
      {method: "POST"},
    )).status).toBe(401);
    expect(await artifactListStatus(adaKey.token)).toBe(200);

    // Another replica deactivates Grace while this process still holds her
    // warmed session; the membership re-read refuses her anyway.
    const grace = {cookies: insertMemberSession(installation, graceId)};
    expect(keyIds(await listKeys(grace))).toEqual([graceKey.apiKey.id]);
    setMemberStatusInStorage(installation, graceId, "inactive");
    expect((await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: grace.cookies.header},
    })).status).toBe(200);
    const staleRotation = await rotate(grace, graceKey.apiKey.id);
    expect(staleRotation.status).toBe(403);
    expect((await errorBody(staleRotation)).message)
      .toBe("An active Artifact Server member is required.");
    expect((await fetch(`${server.baseUrl}/api/v1/api-keys`, {
      headers: {Cookie: grace.cookies.header},
    })).status).toBe(403);

    // Deactivation through this process ends the session outright.
    expect((await fetch(
      `${server.baseUrl}/api/v1/members/${adaId}/deactivate`,
      {headers: browserHeaders(administrator), method: "POST"},
    )).status).toBe(200);
    expect((await rotate(ada, adaKey.apiKey.id)).status).toBe(401);

    const unchanged = await listKeys({cookies: administrator});
    expect(unchanged.filter(({rotatedFromId}) => rotatedFromId !== null)).toEqual([]);
    expect(unchanged.find(({id}) => id === graceKey.apiKey.id)?.revokedAt).toBeNull();
  });

  async function admitMember(
    administrator: {readonly csrf: string; readonly header: string},
    displayName: string,
    email: string,
  ): Promise<string> {
    const response = await fetch(`${server.baseUrl}/api/v1/members`, {
      body: JSON.stringify({displayName, email, role: "member"}),
      headers: browserHeaders(administrator),
      method: "POST",
    });
    expect(response.status).toBe(201);
    return z.object({member: z.object({id: z.string()})})
      .parse(await response.json()).member.id;
  }

  async function issueKey(
    administrator: {readonly csrf: string; readonly header: string},
    input: {
      readonly capabilities?: readonly string[];
      readonly expiresAt?: string;
      readonly memberId?: string;
      readonly name: string;
    },
  ): Promise<z.infer<typeof issuedKeySchema>> {
    const common = {
      capabilities: input.capabilities ?? ["artifact:read"],
      expiresAt: input.expiresAt ?? "2099-01-01T00:00:00.000Z",
      name: input.name,
    };
    const body = input.memberId === undefined
      ? common
      : {...common, memberId: input.memberId};
    const response = await fetch(`${server.baseUrl}/api/v1/api-keys`, {
      body: JSON.stringify(body),
      headers: browserHeaders(administrator),
      method: "POST",
    });
    expect(response.status).toBe(201);
    return issuedKeySchema.parse(await response.json());
  }

  async function listKeys(caller: Caller): Promise<z.infer<typeof apiKeySchema>[]> {
    const response = await fetch(`${server.baseUrl}/api/v1/api-keys`, {
      headers: "token" in caller
        ? {Authorization: `Bearer ${caller.token}`}
        : {Cookie: caller.cookies.header},
    });
    expect(response.status).toBe(200);
    return apiKeyListSchema.parse(await response.json()).apiKeys;
  }

  function rotate(caller: Caller, keyId: string): Promise<Response> {
    return fetch(
      `${server.baseUrl}/api/v1/api-keys/${encodeURIComponent(keyId)}/rotate`,
      {
        headers: "token" in caller
          ? {Authorization: `Bearer ${caller.token}`}
          : browserHeaders(caller.cookies),
        method: "POST",
      },
    );
  }

  async function sessionPrincipalId(caller: Caller): Promise<string> {
    const response = await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: "token" in caller
        ? {Authorization: `Bearer ${caller.token}`}
        : {Cookie: caller.cookies.header},
    });
    expect(response.status).toBe(200);
    return sessionSchema.parse(await response.json()).principal.id;
  }

  function artifactListStatus(token: string): Promise<number> {
    return fetch(`${server.baseUrl}/api/v1/artifacts`, {
      headers: {Authorization: `Bearer ${token}`},
    }).then((response) => response.status);
  }

  function browserHeaders(
    cookies: {readonly csrf: string; readonly header: string},
  ): Headers {
    return new Headers({
      "Content-Type": "application/json",
      Cookie: cookies.header,
      Origin: server.baseUrl,
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "X-CSRF-Token": cookies.csrf,
    });
  }
});

function keyIds(apiKeys: readonly {readonly id: string}[]): string[] {
  return apiKeys.map(({id}) => id).toSorted();
}

async function errorBody(
  response: Response,
): Promise<{readonly code: string; readonly message: string}> {
  return errorSchema.parse(await response.json()).error;
}
