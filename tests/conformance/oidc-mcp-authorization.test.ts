import {createServer, type Server} from "node:http";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTPayload,
} from "jose";
import {Effect, Predicate, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  browserLoginKinds,
  privateTeamBrowserAccess,
} from "../../src/core/browser-access.js";
import {createOidcIdentityProvider} from
  "../../src/identity/oidc-identity-provider.js";
import {createOidcHostedAuthentication} from
  "../../src/identity/oidc-hosted-authentication.js";
import {OidcMcpBearerVerifier} from
  "../../src/identity/oidc-mcp-bearer-verifier.js";
import {loadOidcAuthorizationServer} from
  "../../src/identity/oidc-oauth-metadata.js";
import type {ExternalMcpBearerVerifier} from
  "../../src/application/authentication.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const protocolVersion = "2026-07-28";
const realmPath = "/realms/artifact";
const resource = "https://staging.artifactserver.test/mcp";
const subject = "9f1d2c3b-0000-4000-8000-artifactserver";
const userEmail = "administrator@example.test";
const administratorGroup = "artifact-admins";
const memberGroup = "artifact-users";
const memberRowSchema = z.object({
  email: z.string(),
  id: z.string(),
  role: z.string(),
  status: z.string(),
});

describe("generic OIDC MCP authorization", () => {
  let installation: TestInstallation;
  let issuer: string;
  let keyId: string;
  let privateKey: CryptoKey;
  let provider: ProviderBoundary;
  let server: RunningTestServer;

  beforeEach(async () => {
    const keys = await generateKeyPair("RS256");
    privateKey = keys.privateKey;
    keyId = crypto.randomUUID();
    const publicJwk = await exportJWK(keys.publicKey);
    provider = await startProviderBoundary({
      jwk: {...publicJwk, alg: "RS256", kid: keyId, use: "sig"},
    });
    issuer = provider.issuer;
    const authorizationServer = await loadOidcAuthorizationServer(issuer);
    installation = await createTestInstallation();
    server = await startTestServer(installation, {
      bootstrapAdministratorEmail: userEmail,
      externalMcpOAuthVerifier: new OidcMcpBearerVerifier({
        audience: resource,
        issuer,
        jwksUri: authorizationServer.jwksUri,
        userInfoEndpoint: authorizationServer.userInfoEndpoint,
      }),
      mcpOAuthResource: {
        authorizationServerMetadata: authorizationServer.metadata,
        resource,
      },
    });
  });

  afterEach(async () => {
    await server.stop();
    await provider.close();
    await removeTestInstallation(installation);
  });

  test("discovery accepts one realm-path issuer and refuses a weaker contract", async () => {
    expect.hasAssertions();
    const authorizationServer = await loadOidcAuthorizationServer(issuer);
    expect(authorizationServer.metadata).toMatchObject({issuer});
    expect(authorizationServer.jwksUri).toBe(
      `${issuer}/protocol/openid-connect/certs`,
    );
    expect(authorizationServer.userInfoEndpoint).toBe(
      `${issuer}/protocol/openid-connect/userinfo`,
    );

    await expect(loadOidcAuthorizationServer(issuer, {
      fetch: async () => documentResponse({
        ...discoveryDocument(issuer),
        issuer: "https://attacker.example",
      }),
    })).rejects.toThrow("different issuer");
    await expect(loadOidcAuthorizationServer(issuer, {
      fetch: async () => documentResponse({
        ...discoveryDocument(issuer),
        code_challenge_methods_supported: ["plain"],
      }),
    })).rejects.toThrow("S256 PKCE");
    await expect(loadOidcAuthorizationServer(issuer, {
      fetch: async () => documentResponse({
        ...discoveryDocument(issuer),
        response_types_supported: ["token"],
      }),
    })).rejects.toThrow("authorization code login");
    await expect(loadOidcAuthorizationServer(issuer, {
      fetch: async () => documentResponse({
        ...discoveryDocument(issuer),
        registration_endpoint: "http://attacker.example/register",
      }),
    })).rejects.toThrow("registration endpoint");
  });

  test("an issuer published with a trailing slash verifies tokens that name it exactly", async () => {
    // Authentik publishes its per-provider issuer with a trailing slash and
    // signs `iss` with that exact string (OIDC Core 3.1.3.7, RFC 8414 3.3).
    const publishedIssuer = `${issuer}/`;
    const discoveryFetch: typeof globalThis.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.endsWith("/.well-known/openid-configuration")
        ? Promise.resolve(documentResponse({
          ...discoveryDocument(issuer),
          issuer: publishedIssuer,
        }))
        : fetch(input, init);
    };
    const hosted = await createOidcHostedAuthentication({
      applicationOrigin: new URL(resource).origin,
      clientId: "artifact-server",
      clientSecret: null,
      fetch: discoveryFetch,
      issuer: publishedIssuer,
      scopes: "openid email profile",
    });
    expect(hosted.mcpOAuthResource.authorizationServerMetadata.issuer)
      .toBe(publishedIssuer);
    const verifier = hosted.externalMcpOAuthVerifier;
    await expect(
      verifiedSubject(verifier, await issueToken({issuer: publishedIssuer})),
    ).resolves.toBe(subject);
    // The comparison stays exact: the same issuer without its slash is refused.
    await expect(verifiedSubject(verifier, await issueToken({issuer})))
      .rejects.toThrow("The OIDC access token is invalid");
    // A published issuer that names a different issuer is refused outright.
    expect(() => new OidcMcpBearerVerifier({
      audience: resource,
      issuer,
      jwksUri: `${issuer}/protocol/openid-connect/certs`,
      tokenIssuer: "https://attacker.example/",
    })).toThrow("must name the configured issuer");
  });

  test("MCP-013-B: an end-user token authenticates once and keeps its own membership", async () => {
    expect.hasAssertions();
    const protectedMetadata = await fetch(
      `${server.baseUrl}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(protectedMetadata.status).toBe(200);
    expect(await protectedMetadata.json()).toMatchObject({
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource,
    });

    const authorizationMetadata = await fetch(
      `${server.baseUrl}/.well-known/oauth-authorization-server`,
    );
    expect(authorizationMetadata.status).toBe(200);
    expect(await authorizationMetadata.json()).toMatchObject({issuer});

    const missing = await mcpDiscovery(null);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain(
      `resource_metadata="${resource.replace(
        "/mcp",
        "/.well-known/oauth-protected-resource/mcp",
      )}"`,
    );

    const token = await issueToken({});
    expect((await mcpDiscovery(token)).status).toBe(200);
    // The token carries the profile, so the issuer is never asked for it.
    expect(provider.userInfoRequests()).toBe(0);
    expect((await mcpDiscovery(token)).status).toBe(200);

    expect((await mcpDiscovery(installation.apiToken)).status).toBe(200);
  });

  test("a lean token resolves its profile through userinfo exactly once", async () => {
    expect.hasAssertions();
    const token = await issueToken({profile: false});
    expect((await mcpDiscovery(token)).status).toBe(200);
    expect(provider.userInfoRequests()).toBe(1);

    expect((await mcpDiscovery(token)).status).toBe(200);
    expect(provider.userInfoRequests()).toBe(1);
  });

  test("only this issuer, this algorithm, and these keys are accepted", async () => {
    expect.hasAssertions();
    const otherIssuer = await startProviderBoundary({
      jwk: await exportedJwk(keyId),
    });
    try {
      // A token another issuer signed with the same key material is still a
      // token for another issuer.
      expect((await mcpDiscovery(await issueToken({
        issuer: otherIssuer.issuer,
      }))).status).toBe(401);
    } finally {
      await otherIssuer.close();
    }

    const symmetric = await new SignJWT({azp: "artifact-server"})
      .setProtectedHeader({alg: "HS256", kid: keyId})
      .setIssuer(issuer)
      .setAudience(resource)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1_000) + 300)
      .setSubject(subject)
      .sign(new TextEncoder().encode("a shared secret is not a signing key"));
    expect((await mcpDiscovery(symmetric)).status).toBe(401);

    const unknownKey = await generateKeyPair("RS256");
    const unknownKid = await new SignJWT({azp: "artifact-server"})
      .setProtectedHeader({alg: "RS256", kid: crypto.randomUUID()})
      .setIssuer(issuer)
      .setAudience(resource)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1_000) + 300)
      .setSubject(subject)
      .sign(unknownKey.privateKey);
    expect((await mcpDiscovery(unknownKid)).status).toBe(401);

    // A fresh verifier has no cached keys, so the outage is the first thing it
    // meets and must not read as a bad token.
    const coldVerifier = new OidcMcpBearerVerifier({
      audience: resource,
      issuer,
      jwksUri: `${issuer}/protocol/openid-connect/certs`,
    });
    provider.setKeysStatus(503);
    try {
      await expect(verifiedSubject(coldVerifier, await issueToken({})))
        .rejects.toThrow("signing keys");
    } finally {
      provider.setKeysStatus(200);
    }
  });

  test("MCP-013-F: wrong token contracts fail closed and issuer outages stay distinct", async () => {
    expect.hasAssertions();
    expect((await mcpDiscovery(await issueToken({
      audience: "https://attacker.example/mcp",
    }))).status).toBe(401);

    expect((await mcpDiscovery(await issueToken({
      issuer: "https://attacker.example",
    }))).status).toBe(401);

    expect((await mcpDiscovery(await issueToken({
      expiresAt: Math.floor(Date.now() / 1_000) - 60,
    }))).status).toBe(401);

    expect((await mcpDiscovery(await issueToken({subject: null}))).status)
      .toBe(401);

    const untrusted = await generateKeyPair("RS256");
    expect((await mcpDiscovery(await issueToken({
      signingKey: untrusted.privateKey,
    }))).status).toBe(401);

    expect((await mcpDiscovery("not-a-jwt")).status).toBe(401);

    expect((await mcpDiscovery(await issueToken({idToken: true}))).status)
      .toBe(401);

    // An ID token from an issuer that does not mark it with a payload typ,
    // minted for a client whose ID happens to be the MCP URL, still carries
    // claims only an ID token has.
    const idTokenClaims = ["nonce", "at_hash", "c_hash"];
    expect(await discoveryStatuses(idTokenClaims.map((claim) => ({
      extraClaims: {auth_time: Math.floor(Date.now() / 1_000), [claim]: "x"},
      type: "JWT",
    })))).toEqual(idTokenClaims.map(() => 401));

    // Any other explicitly typed JWT from the same issuer is not an access
    // token either.
    const otherTypes = ["logout+jwt", "secevent+jwt", "oauth-id-jag+jwt", "id+jwt"];
    expect(await discoveryStatuses(otherTypes.map((type) => ({type}))))
      .toEqual(otherTypes.map(() => 401));

    provider.setUserInfoStatus(401);
    expect((await mcpDiscovery(await issueToken({profile: false}))).status)
      .toBe(401);
    provider.setUserInfoStatus(503);
    expect((await mcpDiscovery(await issueToken({profile: false}))).status)
      .toBe(500);
  });

  test("the access-token types issuers really send are accepted", async () => {
    expect.hasAssertions();
    // RFC 9068 says at+jwt; Keycloak and many others say JWT or nothing.
    // The first request binds the member, so the rest can run together.
    expect((await mcpDiscovery(await issueToken({}))).status).toBe(200);
    const types = ["at+jwt", "application/at+jwt", "AT+JWT", "JWT"];
    expect(await discoveryStatuses(types.map((type) => ({type}))))
      .toEqual(types.map(() => 200));
  });

  test("an unverified email cannot claim the administrator or link to a member", async () => {
    expect.hasAssertions();
    const intruder = "0b7e7f7c-0000-4000-8000-intruder";

    // On a fresh installation the bootstrap email would admit an administrator.
    expect((await mcpDiscovery(await issueToken({
      emailVerified: null,
      subject: intruder,
    }))).status).toBe(401);
    expect((await mcpDiscovery(await issueToken({
      emailVerified: false,
      subject: intruder,
    }))).status).toBe(401);

    // The real person arrives with a verified address and becomes the member.
    expect((await mcpDiscovery(await issueToken({}))).status).toBe(200);

    // The same unverified address still cannot link to that admitted member.
    expect((await mcpDiscovery(await issueToken({
      emailVerified: null,
      subject: intruder,
    }))).status).toBe(401);

    // A subject that is already bound is known by issuer and subject alone.
    expect((await mcpDiscovery(await issueToken({emailVerified: null})))
      .status).toBe(200);
    expect((await mcpDiscovery(await issueToken({profile: false}))).status)
      .toBe(200);
    expect(provider.userInfoRequests()).toBe(0);
  });

  test("a token that names several audiences is accepted", async () => {
    expect.hasAssertions();
    // Keycloak names account beside the requested audience, so membership of
    // the MCP resource is what grants access.
    expect((await mcpDiscovery(await issueToken({
      audience: [resource, "account"],
    }))).status).toBe(200);
  });

  test("the MCP resource follows the application origin and nothing else opens it", async () => {
    expect.hasAssertions();
    const hosted = await createOidcHostedAuthentication({
      applicationOrigin: "https://staging.artifactserver.test",
      clientId: "artifact-server",
      clientSecret: null,
      issuer,
      scopes: "openid email profile",
    });
    expect(hosted.mcpOAuthResource.resource).toBe(resource);
    expect(hosted.mcpOAuthResource.authorizationServerMetadata)
      .toMatchObject({issuer});
    await expect(verifiedSubject(hosted.externalMcpOAuthVerifier, await
      issueToken({}))).resolves.toBe(subject);
    await expect(verifiedSubject(hosted.externalMcpOAuthVerifier, await
      issueToken({audience: "artifact-server"})))
      .rejects.toThrow("for another resource");
    await expect(verifiedSubject(hosted.externalMcpOAuthVerifier, await
      issueToken({audience: ["account", "https://attacker.example/mcp"]})))
      .rejects.toThrow("for another resource");
    await expect(verifiedSubject(hosted.externalMcpOAuthVerifier, await
      issueToken({idToken: true}))).rejects.toThrow("ID token is not");
  });

  test("without group roles a groups claim, even a malformed one, changes nothing", async () => {
    expect.hasAssertions();
    expect((await mcpDiscovery(await issueToken({groups: ["unrelated"]})))
      .status).toBe(200);
    expect((await mcpDiscovery(await issueToken({groups: "not-a-list"})))
      .status).toBe(200);
    expect(members(installation)).toEqual([expect.objectContaining({
      email: userEmail,
      role: "administrator",
      status: "active",
    })]);
  });

  describe("with issuer group roles", () => {
    beforeEach(async () => {
      // Replace the plain server before anyone has signed in.
      await server.stop();
      const authorizationServer = await loadOidcAuthorizationServer(issuer);
      server = await startTestServer(installation, {
        bootstrapAdministratorEmail: userEmail,
        // Group roles come with a private-team installation; a local-owner
        // one would keep its stable administrator out of group mapping.
        browserAccess: privateTeamBrowserAccess(browserLoginKinds.oidc),
        externalMcpOAuthVerifier: new OidcMcpBearerVerifier({
          audience: resource,
          groupsClaim: "groups",
          issuer,
          jwksUri: authorizationServer.jwksUri,
          userInfoEndpoint: authorizationServer.userInfoEndpoint,
        }),
        groupRolePolicy: {
          administratorGroups: [administratorGroup],
          memberGroups: [memberGroup],
        },
        interactiveIdentityProvider: createOidcIdentityProvider({
          applicationOrigin: new URL(resource).origin,
          clientId: "artifact-server",
          clientSecret: null,
          issuer,
          scopes: "openid email profile",
        }),
        mcpOAuthResource: {
          authorizationServerMetadata: authorizationServer.metadata,
          resource,
        },
      });
    });

    test("groups admit a member or an administrator and every later token re-applies them", async () => {
      expect.hasAssertions();
      await admitSecondAdministrator();
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      const [admitted] = person(installation);
      expect(admitted).toMatchObject({role: "member", status: "active"});

      // Promotion and demotion follow the groups of each presented token.
      expect((await mcpDiscovery(await issueToken({
        groups: [memberGroup, administratorGroup],
      }))).status).toBe(200);
      expect(person(installation)).toEqual([
        {...admitted, role: "administrator"},
      ]);
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      expect(person(installation)).toEqual([{...admitted, role: "member"}]);
    });

    test("a person in no admitted group is refused and their membership deactivated", async () => {
      expect.hasAssertions();
      await admitSecondAdministrator();
      expect((await mcpDiscovery(await issueToken({
        groups: [administratorGroup],
      }))).status).toBe(200);
      const [admitted] = person(installation);
      expect(admitted).toMatchObject({role: "administrator", status: "active"});

      // Group names compare exactly, so a differently cased group is no group.
      expect((await mcpDiscovery(await issueToken({
        groups: ["Artifact-Admins", "unrelated"],
      }))).status).toBe(401);
      expect(person(installation)).toEqual([
        {...admitted, status: "inactive"},
      ]);
      // A token without the claim says nothing about groups: no return.
      expect((await mcpDiscovery(await issueToken({}))).status).toBe(401);

      // Returning to a group restores the same member rather than a new one.
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      expect(person(installation)).toEqual([
        {...admitted, role: "member", status: "active"},
      ]);
    });

    test("a token without the groups claim keeps an active member's role and status", async () => {
      expect.hasAssertions();
      await admitSecondAdministrator();
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      const before = members(installation);
      expect((await mcpDiscovery(await issueToken({}))).status).toBe(200);
      expect(members(installation)).toEqual(before);
    });

    test("a call whose groups match the stored role writes nothing", async () => {
      expect.hasAssertions();
      await admitSecondAdministrator();
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      const before = identityWrites(installation);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      expect((await mcpDiscovery(await issueToken({}))).status).toBe(200);
      expect(identityWrites(installation)).toEqual(before);
      // A real change still writes.
      expect((await mcpDiscovery(await issueToken({
        groups: [administratorGroup],
      }))).status).toBe(200);
      expect(identityWrites(installation)).not.toEqual(before);
    });

    test("the last administrator keeps the role and access its groups would take away", async () => {
      expect.hasAssertions();
      expect((await mcpDiscovery(await issueToken({
        groups: [administratorGroup],
      }))).status).toBe(200);
      const [admitted] = person(installation);
      expect((await mcpDiscovery(await issueToken({groups: [memberGroup]})))
        .status).toBe(200);
      expect((await mcpDiscovery(await issueToken({groups: ["unrelated"]})))
        .status).toBe(200);
      expect(person(installation)).toEqual([admitted]);
    });

    test("the bootstrap email admits no one outside the groups", async () => {
      expect.hasAssertions();
      // Without a policy this verified bootstrap email would become the first
      // administrator of the empty installation.
      expect((await mcpDiscovery(await issueToken({}))).status).toBe(401);
      expect((await mcpDiscovery(await issueToken({groups: []}))).status)
        .toBe(401);
      expect(members(installation)).toEqual([]);
      // Verified email is still required before any group counts.
      expect((await mcpDiscovery(await issueToken({
        emailVerified: false,
        groups: [administratorGroup],
      }))).status).toBe(401);
      expect(members(installation)).toEqual([]);
    });

    test("a malformed groups claim is refused as a provider failure", async () => {
      expect.hasAssertions();
      expect((await mcpDiscovery(await issueToken({groups: administratorGroup})))
        .status).toBe(500);
      expect((await mcpDiscovery(await issueToken({
        groups: [administratorGroup, 7],
      }))).status).toBe(500);
      expect(members(installation)).toEqual([]);
    });

    test("a lean token takes its groups from userinfo on every call", async () => {
      expect.hasAssertions();
      await admitSecondAdministrator();
      provider.setUserInfoGroups([administratorGroup]);
      expect((await mcpDiscovery(await issueToken({profile: false}))).status)
        .toBe(200);
      expect(person(installation)).toEqual([
        expect.objectContaining({role: "administrator", status: "active"}),
      ]);
      provider.setUserInfoGroups(null);
      // With userinfo silent, the token's own claim decides.
      expect((await mcpDiscovery(await issueToken({
        groups: [memberGroup],
        profile: false,
      }))).status).toBe(200);
      expect(person(installation)).toEqual([
        expect.objectContaining({role: "member", status: "active"}),
      ]);
      expect(provider.userInfoRequests()).toBe(2);
    });

    /** Admit another administrator, so the person under test is not the last. */
    async function admitSecondAdministrator(): Promise<void> {
      expect((await mcpDiscovery(await issueToken({
        email: secondAdministratorEmail,
        groups: [administratorGroup],
        subject: "subject-second-administrator",
      }))).status).toBe(200);
    }
  });

  async function issueToken(options: {
    readonly audience?: string | string[];
    readonly email?: string;
    /** `null` leaves the claim out. */
    readonly emailVerified?: boolean | null;
    readonly expiresAt?: number;
    readonly extraClaims?: Readonly<Record<string, number | string>>;
    /** The `groups` claim, malformed shapes included; left out unless given. */
    readonly groups?: readonly (number | string)[] | string;
    readonly idToken?: boolean;
    readonly issuer?: string;
    readonly profile?: boolean;
    readonly signingKey?: CryptoKey;
    readonly subject?: string | null;
    /** The JOSE header `typ`; left out unless given. */
    readonly type?: string;
  }): Promise<string> {
    const claims: JWTPayload = {
      azp: "artifact-server",
      scope: "openid profile email",
    };
    if (options.profile !== false) {
      Object.assign(claims, {
        email: options.email ?? userEmail,
        name: "Artifact Administrator",
        preferred_username: "administrator",
      });
      if (options.emailVerified !== null) {
        claims["email_verified"] = options.emailVerified ?? true;
      }
    }
    if (options.extraClaims !== undefined) {
      Object.assign(claims, options.extraClaims);
    }
    if (options.groups !== undefined) claims["groups"] = options.groups;
    if (options.idToken === true) claims["typ"] = "ID";
    const token = new SignJWT(claims)
      .setProtectedHeader(options.type === undefined
        ? {alg: "RS256", kid: keyId}
        : {alg: "RS256", kid: keyId, typ: options.type})
      .setIssuer(options.issuer ?? issuer)
      .setAudience(options.audience ?? resource)
      .setIssuedAt()
      .setExpirationTime(
        options.expiresAt ?? Math.floor(Date.now() / 1_000) + 300,
      );
    if (options.subject !== null) token.setSubject(options.subject ?? subject);
    return token.sign(options.signingKey ?? privateKey);
  }

  /** Present one token per variant at once; each is judged on its own. */
  async function discoveryStatuses(
    variants: readonly Parameters<typeof issueToken>[0][],
  ): Promise<readonly number[]> {
    const tokens = await Promise.all(variants.map(issueToken));
    const responses = await Promise.all(tokens.map(mcpDiscovery));
    return responses.map((response) => response.status);
  }

  function mcpDiscovery(token: string | null): Promise<Response> {
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": protocolVersion,
      "Mcp-Method": "server/discover",
    });
    if (token !== null) headers.set("Authorization", `Bearer ${token}`);
    return fetch(`${server.baseUrl}/mcp`, {
      body: JSON.stringify({
        id: crypto.randomUUID(),
        jsonrpc: "2.0",
        method: "server/discover",
        params: {
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: {},
            [CLIENT_INFO_META_KEY]: {name: "oidc-auth-test", version: "1"},
            [PROTOCOL_VERSION_META_KEY]: protocolVersion,
          },
        },
      }),
      headers,
      method: "POST",
    });
  }
});

function verifiedSubject(
  verifier: ExternalMcpBearerVerifier,
  token: string,
): Promise<string> {
  return Effect.runPromise(
    verifier.verify(Redacted.make(token)).pipe(
      Effect.map((verified) => verified.subject),
    ),
  );
}

const secondAdministratorEmail = "second-administrator@example.test";

/** The members other than the second administrator some tests admit. */
function person(
  installation: TestInstallation,
): readonly z.infer<typeof memberRowSchema>[] {
  return members(installation)
    .filter(({email}) => email !== secondAdministratorEmail);
}

/** Every member and binding timestamp, which any identity write moves. */
function identityWrites(installation: TestInstallation): readonly string[] {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
    {readOnly: true},
  );
  try {
    const rows = database.prepare(`
      SELECT 'member:' || id || ':' || role || ':' || status || ':' || updated_at AS row
      FROM installation_members
      UNION ALL
      SELECT 'binding:' || subject || ':' || member_id || ':' || bound_at
      FROM external_identities
      ORDER BY row
    `).all();
    return rows.map((row) => z.object({row: z.string()}).parse(row).row);
  } finally {
    database.close();
  }
}

function members(
  installation: TestInstallation,
): readonly z.infer<typeof memberRowSchema>[] {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
    {readOnly: true},
  );
  try {
    return database
      .prepare("SELECT id, email, role, status FROM installation_members ORDER BY created_at")
      .all()
      .map((row) => memberRowSchema.parse(row));
  } finally {
    database.close();
  }
}

interface ProviderBoundary {
  readonly issuer: string;
  close(): Promise<void>;
  setKeysStatus(status: number): void;
  setUserInfoGroups(groups: readonly string[] | null): void;
  setUserInfoStatus(status: number): void;
  userInfoRequests(): number;
}

async function startProviderBoundary(options: {
  readonly jwk: JWK;
}): Promise<ProviderBoundary> {
  let keysStatus = 200;
  let userInfoGroups: readonly string[] | null = null;
  let userInfoRequestCount = 0;
  let userInfoStatus = 200;
  let issuer = "";
  const provider = createServer((request, response) => {
    if (request.url === `${realmPath}/.well-known/openid-configuration`) {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(discoveryDocument(issuer)));
      return;
    }
    if (request.url === `${realmPath}/protocol/openid-connect/certs`) {
      if (keysStatus !== 200) {
        response.statusCode = keysStatus;
        response.end();
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({keys: [options.jwk]}));
      return;
    }
    if (request.url === `${realmPath}/protocol/openid-connect/userinfo`) {
      userInfoRequestCount += 1;
      if (userInfoStatus !== 200) {
        response.statusCode = userInfoStatus;
        response.end();
        return;
      }
      if (request.headers.authorization?.startsWith("Bearer ") !== true) {
        response.statusCode = 401;
        response.end();
        return;
      }
      response.setHeader("Content-Type", "application/json");
      const profile: JWTPayload = {
        email: userEmail,
        email_verified: true,
        family_name: "Administrator",
        given_name: "Artifact",
        sub: subject,
      };
      if (userInfoGroups !== null) profile["groups"] = userInfoGroups;
      response.end(JSON.stringify(profile));
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await listen(provider);
  const address = provider.address();
  if (address === null || Predicate.isString(address)) {
    throw new Error("The OIDC test boundary did not bind a TCP port.");
  }
  issuer = `http://127.0.0.1:${address.port}${realmPath}`;
  return {
    close: () => close(provider),
    issuer,
    setKeysStatus: (status) => {
      keysStatus = status;
    },
    setUserInfoGroups: (groups) => {
      userInfoGroups = groups;
    },
    setUserInfoStatus: (status) => {
      userInfoStatus = status;
    },
    userInfoRequests: () => userInfoRequestCount,
  };
}

async function exportedJwk(keyId: string): Promise<JWK> {
  const keys = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(keys.publicKey);
  return {...publicJwk, alg: "RS256", kid: keyId, use: "sig"};
}

function discoveryDocument(issuer: string) {
  return {
    authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    issuer,
    jwks_uri: `${issuer}/protocol/openid-connect/certs`,
    registration_endpoint: `${issuer}/clients-registrations/openid-connect`,
    response_types_supported: ["code"],
    scopes_supported: ["openid", "profile", "email"],
    token_endpoint: `${issuer}/protocol/openid-connect/token`,
    userinfo_endpoint: `${issuer}/protocol/openid-connect/userinfo`,
  };
}

type DiscoveryDocument = ReturnType<typeof discoveryDocument>;

function documentResponse(document: DiscoveryDocument): Response {
  return new Response(JSON.stringify(document), {
    headers: {"Content-Type": "application/json"},
    status: 200,
  });
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error));
  });
}
