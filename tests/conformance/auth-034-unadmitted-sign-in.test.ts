import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {Effect, Redacted} from "effect";
import {z} from "zod";

import {createOidcIdentityProvider} from
  "../../src/identity/oidc-identity-provider.js";
import {WorkOsIdentityProvider} from
  "../../src/identity/workos-identity-provider.js";
import {
  browserLoginKinds,
  privateTeamBrowserAccess,
} from "../../src/core/browser-access.js";
import {
  createTestInstallation,
  fetchVersion,
  removeTestInstallation,
  reserveLoopbackPort,
  startTestServer,
  type RunningTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";
import {
  followStubOidcLogin,
  startStubOidcLogin,
  startStubOidcProvider,
  type RunningStubOidcProvider,
  type StubOidcAuthorization,
} from "../support/stub-oidc-provider.js";

const administratorEmail = "administrator@example.test";
const strangerEmail = "stranger@example.test";
const strangerSubject = "stub-oidc-subject-stranger";
const clientSecret = "stub-oidc-client-secret-with-entropy";
const deniedMessage = "This person has not been admitted to the Artifact Server.";
// What a browser sends for a top-level navigation. Node's fetch rewrites
// Sec-Fetch-Mode, so callbacks go through the harness's raw HTTP client.
const browserNavigationHeaders = {
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "cross-site",
};
const failureSchema = z.strictObject({
  error: z.strictObject({code: z.string(), message: z.string()}),
});
const sessionResponseSchema = z.object({
  principal: z.object({kind: z.literal("human")}),
});
const countRowSchema = z.object({total: z.number().int().nonnegative()});

describe("browser sign-in as a person who is not admitted", () => {
  let installation: TestInstallation;
  let provider: RunningStubOidcProvider;
  let server: RunningTestServer | null = null;

  beforeEach(async () => {
    installation = await createTestInstallation();
    provider = await startStubOidcProvider({
      clientId: "artifact-server-oidc-test",
      clientSecret,
    });
  });

  afterEach(async () => {
    if (server !== null) await server.stop();
    server = null;
    await provider.stop();
    await removeTestInstallation(installation);
  });

  test("AUTH-034-B: a refused browser sign-in names the provider account and switches accounts with prompt=select_account", async () => {
    server = await startOidcServer(installation, provider);
    provider.claims.email = strangerEmail;
    provider.claims.subject = strangerSubject;

    const refusedLogin = await startStubOidcLogin(
      server.baseUrl,
      "/projects/research?view=latest",
    );
    // The normal sign-in path leaves provider session reuse to the provider.
    expect(refusedLogin.authorizationUrl.searchParams.has("prompt")).toBe(false);
    expect(provider.authorizationRequests()[0]?.prompt).toBeNull();

    const refused = await completeInBrowser(server, refusedLogin);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
    expect(refused.headers.get("referrer-policy")).toBe("no-referrer");
    expect(refused.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(refused.headers.get("content-security-policy")).not.toContain(
      "script-src",
    );
    expect(applicationCookies(refused.headers.getSetCookie())).toEqual([]);
    const page = await refused.text();
    expect(page).toContain("<h1 id=\"sign-in-denied-title\">This account is not admitted</h1>");
    expect(providerEmailOnPage(page)).toBe(strangerEmail);
    expect(page).toContain(deniedMessage);
    expect(page).not.toContain(strangerSubject);
    expect(page).not.toContain("<script");

    const switchUrl = differentAccountLink(page, server.baseUrl);
    expect(switchUrl.origin).toBe(server.baseUrl);
    expect(switchUrl.pathname).toBe("/auth/login");
    expect(switchUrl.searchParams.get("prompt")).toBe("select_account");
    expect(switchUrl.searchParams.get("returnTo"))
      .toBe("/projects/research?view=latest");

    provider.claims.email = administratorEmail;
    provider.claims.subject = "stub-oidc-subject-administrator";
    const switched = await followStubOidcLogin(switchUrl);
    expect(switched.authorizationUrl.searchParams.get("prompt"))
      .toBe("select_account");
    const [refusedAttempt, switchedAttempt] = provider.authorizationRequests();
    expect(switchedAttempt?.prompt).toBe("select_account");
    expect(switchedAttempt?.state).not.toBe(refusedAttempt?.state);
    expect(switchedAttempt?.nonce).not.toBe(refusedAttempt?.nonce);
    expect(switched.handshakeCookie).not.toBe(refusedLogin.handshakeCookie);

    const signedIn = await completeInBrowser(server, switched);
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("location"))
      .toBe("/projects/research?view=latest");
    const session = await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Cookie: applicationCookies(signedIn.headers.getSetCookie()).join("; ")},
    });
    expect(session.status).toBe(200);
    sessionResponseSchema.parse(await session.json());
    expect(rowCount(installation, "installation_members")).toBe(1);
    expect(rowCount(installation, "external_identities")).toBe(1);
    expect(rowCount(installation, "application_sessions")).toBe(1);
  });

  test("AUTH-034-F: the refusal page escapes the provider email, API clients keep JSON, and nothing is created", async () => {
    server = await startOidcServer(installation, provider);
    const hostileEmail =
      "\"><script>alert(1)</script><img src=x onerror=alert(2)>'&@example.test";
    provider.claims.email = hostileEmail;
    provider.claims.subject = strangerSubject;

    const hostile = await completeInBrowser(
      server,
      await startStubOidcLogin(server.baseUrl, "/\"><script>alert(3)</script>"),
    );
    expect(hostile.status).toBe(403);
    const page = await hostile.text();
    expect(page).not.toContain("<script");
    expect(page).not.toContain("<img");
    expect(page).toContain(
      "&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;&#39;&amp;@example.test",
    );
    expect(providerEmailOnPage(page)).toBe(hostileEmail);
    // A hostile returnTo stays an encoded same-origin value inside the link.
    const switchUrl = differentAccountLink(page, server.baseUrl);
    expect(switchUrl.origin).toBe(server.baseUrl);
    expect(switchUrl.pathname).toBe("/auth/login");
    expect(switchUrl.searchParams.get("returnTo"))
      .toBe("/%22%3E%3Cscript%3Ealert(3)%3C/script%3E");

    provider.claims.email = strangerEmail;
    const running = server;
    await Promise.all([
      {Accept: "application/json"},
      {},
      // A script fetch that claims to accept HTML is still not a navigation.
      {Accept: "text/html", "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors"},
    ].map(async (headers) => {
      const authorization = await startStubOidcLogin(running.baseUrl);
      const refused = await fetchVersion(
        running,
        authorization.callbackUrl.toString(),
        "GET",
        {...headers, Cookie: authorization.handshakeCookie},
      );
      expect(refused.status).toBe(403);
      expect(refused.headers.get("content-type")).toContain("application/json");
      expect(applicationCookies(refused.headers.getSetCookie())).toEqual([]);
      const body = await refused.text();
      expect(body).not.toContain(strangerEmail);
      expect(failureSchema.parse(JSON.parse(body))).toEqual({
        error: {code: "IDENTITY_ADMISSION_DENIED", message: deniedMessage},
      });
    }));

    // An unverified email is refused with its own reason on the same page.
    provider.claims.email = administratorEmail;
    provider.claims.emailVerified = false;
    const unverified = await completeInBrowser(
      server,
      await startStubOidcLogin(server.baseUrl),
    );
    expect(unverified.status).toBe(403);
    const unverifiedPage = await unverified.text();
    expect(providerEmailOnPage(unverifiedPage)).toBe(administratorEmail);
    expect(unverifiedPage).toContain(
      "The login provider did not verify the email address.",
    );
    expect(applicationCookies(unverified.headers.getSetCookie())).toEqual([]);

    // /auth/login asks for account choice only; it forwards no other prompt.
    const requestsBefore = provider.authorizationRequests().length;
    await Promise.all(
      ["none", "login", "consent", "select_account login"].map(async (prompt) => {
        const rejected = await fetch(
          `${running.baseUrl}/auth/login?prompt=${encodeURIComponent(prompt)}`,
          {redirect: "manual"},
        );
        expect(rejected.status).toBe(422);
        expect(rejected.headers.get("location")).toBeNull();
      }),
    );
    expect(provider.authorizationRequests()).toHaveLength(requestsBefore);

    expect(rowCount(installation, "installation_members")).toBe(0);
    expect(rowCount(installation, "external_identities")).toBe(0);
    expect(rowCount(installation, "application_sessions")).toBe(0);
  });

  test("WorkOS account selection forces AuthKit re-authentication instead of sending an undocumented prompt", async () => {
    const workos = new WorkOsIdentityProvider({
      apiKey: Redacted.make("sk_test_account_selection", {label: "workos-api-key"}),
      clientId: "client_account_selection",
      redirectUri: "https://artifacts.example.test/auth/callback",
    });
    const normal = new URL(
      (await Effect.runPromise(workos.start({selectAccount: false})))
        .authorizationUrl,
    );
    expect(normal.searchParams.get("provider")).toBe("authkit");
    expect(normal.searchParams.has("max_age")).toBe(false);
    expect(normal.searchParams.has("prompt")).toBe(false);

    const choose = new URL(
      (await Effect.runPromise(workos.start({selectAccount: true})))
        .authorizationUrl,
    );
    expect(choose.searchParams.get("max_age")).toBe("0");
    expect(choose.searchParams.has("prompt")).toBe(false);
    expect(choose.searchParams.get("state"))
      .not.toBe(normal.searchParams.get("state"));
  });
});

async function startOidcServer(
  installation: TestInstallation,
  provider: RunningStubOidcProvider,
): Promise<RunningTestServer> {
  const port = await reserveLoopbackPort();
  const applicationOrigin = `http://127.0.0.1:${port}`;
  return startTestServer(installation, {
    applicationOrigin,
    bootstrapAdministratorEmail: administratorEmail,
    browserAccess: privateTeamBrowserAccess(browserLoginKinds.oidc),
    interactiveIdentityProvider: createOidcIdentityProvider({
      applicationOrigin,
      clientId: provider.clientId,
      clientSecret: Redacted.make(clientSecret, {label: "oidc-client-secret"}),
      issuer: provider.issuer,
      scopes: "openid email profile",
    }),
    port,
  });
}

function completeInBrowser(
  server: RunningTestServer,
  authorization: StubOidcAuthorization,
): Promise<Response> {
  return fetchVersion(server, authorization.callbackUrl.toString(), "GET", {
    ...browserNavigationHeaders,
    Cookie: authorization.handshakeCookie,
  });
}

function applicationCookies(setCookieHeaders: readonly string[]): string[] {
  return setCookieHeaders
    .filter((value) =>
      value.startsWith("artifact_session=") || value.startsWith("artifact_csrf=")
    )
    .map((value) => value.split(";", 1)[0] ?? "");
}

/** Read the email the page shows, decoding HTML text exactly once. */
function providerEmailOnPage(page: string): string {
  const match = /<strong data-provider-email>([^<]*)<\/strong>/u.exec(page);
  if (match?.[1] === undefined) {
    throw new Error("The refusal page does not show the provider email.");
  }
  return decodeHtmlText(match[1]);
}

function differentAccountLink(page: string, baseUrl: string): URL {
  const match =
    /<a class="button" href="([^"]*)">Sign in with a different account<\/a>/u
      .exec(page);
  if (match?.[1] === undefined) {
    throw new Error("The refusal page does not offer a different account.");
  }
  return new URL(decodeHtmlText(match[1]), baseUrl);
}

function decodeHtmlText(value: string): string {
  return value.replace(/&(quot|amp|#39|lt|gt);/gu, (_entity, name: string) => {
    switch (name) {
      case "quot":
        return "\"";
      case "#39":
        return "'";
      case "lt":
        return "<";
      case "gt":
        return ">";
      default:
        return "&";
    }
  });
}

function rowCount(installation: TestInstallation, table: string): number {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
    {readOnly: true},
  );
  try {
    return countRowSchema.parse(
      database.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get(),
    ).total;
  } finally {
    database.close();
  }
}
