import {randomBytes, randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";

import {Effect, Redacted} from "effect";
import {SqlClient} from "effect/unstable/sql/SqlClient";
import {afterAll, beforeAll, describe, expect, test} from "vitest";

import {PostgresDatabase} from "../../src/storage/postgres-database.js";

/**
 * RDS IAM tokens are used as the Postgres password. A local Postgres cannot
 * verify an AWS signature, so these tests drive the same seam with a role whose
 * password stands in for the token: whatever the token source returns is what
 * the pool must send for each new connection.
 */
const region = "us-east-1";
let adminDatabase: PostgresDatabase;
let adminUrl: URL;
let databaseName: string;
const createdRoles: string[] = [];

beforeAll(async () => {
  adminUrl = new URL(readDatabaseUrl());
  adminDatabase = await PostgresDatabase.inspect({
    applicationName: "artifact-server-iam-test-admin",
    maxConnections: 1,
    url: Redacted.make(adminUrl.toString()),
  });
  const rows = await adminSql<{readonly name: string}>(
    "SELECT current_database() AS name",
  );
  databaseName = rows[0]?.name ?? "";
});

afterAll(async () => {
  await Promise.all(createdRoles.map((role) => dropRole(role).catch(() => undefined)));
  await adminDatabase.close();
});

describe("RDS IAM database authentication", () => {
  test("OPS-012-B every new Postgres connection authenticates with the token source's latest value", async () => {
    const first = newPassword();
    const role = await createRole(first);
    let token = first;
    let signed = 0;
    const database = await PostgresDatabase.inspect({
      applicationName: "artifact-server-iam-test-rotation",
      authentication: {
        generateToken: () => {
          signed += 1;
          return Promise.resolve(token);
        },
        kind: "rds-iam",
        refreshInterval: "100 millis",
        region,
      },
      maxConnections: 1,
      url: Redacted.make(roleUrl(role)),
    });
    try {
      await database.health();
      expect(await currentUser(database)).toBe(role);

      // Rotate the credential, wait for the background refresh, then drop the
      // open session. The next connection can only succeed with the new token:
      // the old one no longer matches the role's password.
      const rotated = newPassword();
      await alterPassword(role, rotated);
      token = rotated;
      await waitFor(() => signed >= 4, "the token to be signed again");
      await terminateSessions(role);
      await eventuallyConnectsAs(database, role);

      // And again, to show it follows every change rather than only the first.
      const third = newPassword();
      await alterPassword(role, third);
      token = third;
      const signedBefore = signed;
      await waitFor(() => signed >= signedBefore + 2, "the next refresh");
      await terminateSessions(role);
      await eventuallyConnectsAs(database, role);
    } finally {
      await database.close();
    }
  });

  test("OPS-012-F a token that cannot be signed, a wrong token, or a URL that carries a password never reaches a working pool and leaks no secret", async () => {
    const password = newPassword();
    const role = await createRole(password);

    // The first token cannot be signed: startup fails before any connection.
    const unsignable = await failureOf(() => PostgresDatabase.inspect({
      applicationName: "artifact-server-iam-test-unsignable",
      authentication: {
        generateToken: () => Promise.reject(new Error("no AWS credentials in test")),
        kind: "rds-iam",
        region,
      },
      maxConnections: 1,
      url: Redacted.make(roleUrl(role)),
    }));
    expect(unsignable).toMatch(/could not be signed: no AWS credentials in test/u);

    // A token the server does not accept fails the first connection, and the
    // failure does not echo the token. The pool connects on first use.
    const wrong = `wrong-token-${randomBytes(8).toString("hex")}`;
    const wrongDatabase = await PostgresDatabase.inspect({
      applicationName: "artifact-server-iam-test-wrong-token",
      authentication: {
        generateToken: () => Promise.resolve(wrong),
        kind: "rds-iam",
        region,
      },
      maxConnections: 1,
      url: Redacted.make(roleUrl(role)),
    });
    try {
      const rejected = await failureOf(() => wrongDatabase.health());
      expect(rejected).toMatch(/password authentication failed/u);
      expect(rejected).not.toContain(wrong);
    } finally {
      await wrongDatabase.close();
    }

    // A URL that still carries a password is refused rather than silently
    // preferring one credential over the other, and the password is not echoed.
    const withPassword = new URL(roleUrl(role));
    withPassword.password = password;
    const refusal = await failureOf(() => PostgresDatabase.inspect({
      applicationName: "artifact-server-iam-test-url-password",
      authentication: {
        generateToken: () => Promise.resolve(password),
        kind: "rds-iam",
        region,
      },
      maxConnections: 1,
      url: Redacted.make(withPassword.toString()),
    }));
    expect(refusal).toContain("must not contain a password");
    expect(refusal).not.toContain(password);
  });

  test("a failed refresh keeps the previous token, which keeps serving new connections", async () => {
    const password = newPassword();
    const role = await createRole(password);
    let signed = 0;
    const database = await PostgresDatabase.inspect({
      applicationName: "artifact-server-iam-test-refresh-failure",
      authentication: {
        generateToken: () => {
          signed += 1;
          return signed === 1
            ? Promise.resolve(password)
            : Promise.reject(new Error("credentials unavailable"));
        },
        kind: "rds-iam",
        refreshInterval: "100 millis",
        region,
      },
      maxConnections: 1,
      url: Redacted.make(roleUrl(role)),
    });
    try {
      await waitFor(() => signed >= 4, "several failed refreshes");
      await terminateSessions(role);
      await eventuallyConnectsAs(database, role);
      expect(await currentUser(database)).toBe(role);
      // Every refresh after the first one failed, yet the connection above worked.
      expect(signed).toBeGreaterThanOrEqual(4);
    } finally {
      await database.close();
    }
  });
});

function readDatabaseUrl(): string {
  const databaseUrl = process.env["ARTIFACT_SERVER_TEST_DATABASE_URL"];
  if (databaseUrl === undefined) {
    throw new Error("Run this test through pnpm test:external-storage-runtime.");
  }
  return databaseUrl;
}

function newPassword(): string {
  return randomBytes(24).toString("hex");
}

function roleUrl(role: string): string {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = "";
  return url.toString();
}

async function createRole(password: string): Promise<string> {
  const role = `iam_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  createdRoles.push(role);
  await adminSql(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await adminSql(`GRANT CONNECT ON DATABASE "${databaseName}" TO ${role}`);
  return role;
}

async function alterPassword(role: string, password: string): Promise<void> {
  await adminSql(`ALTER ROLE ${role} PASSWORD '${password}'`);
}

async function terminateSessions(role: string): Promise<void> {
  await adminSql(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${role}'`,
  );
}

async function dropRole(role: string): Promise<void> {
  await terminateSessions(role);
  await adminSql(`REVOKE CONNECT ON DATABASE "${databaseName}" FROM ${role}`);
  await adminSql(`DROP ROLE IF EXISTS ${role}`);
}

async function currentUser(database: PostgresDatabase): Promise<string> {
  const rows = await database.run(Effect.gen(function*() {
    const sql = yield* SqlClient;
    return yield* sql.unsafe<{readonly name: string}>(
      "SELECT current_user AS name",
    );
  }));
  return rows[0]?.name ?? "";
}

function adminSql<Row extends object = object>(
  statement: string,
): Promise<readonly Row[]> {
  return adminDatabase.run(Effect.gen(function*() {
    const sql = yield* SqlClient;
    return yield* sql.unsafe<Row>(statement);
  }));
}

/** The text of the error that `run` rejects with, or an empty string when it succeeds. */
async function failureOf<A>(run: () => Promise<A>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error
      ? JSON.stringify(error, Object.getOwnPropertyNames(error))
      : "a non-Error was thrown";
  }
  return "";
}

/** A pool replaces a dropped connection on its next use, so allow it a moment. */
async function eventuallyConnectsAs(
  database: PostgresDatabase,
  role: string,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const connectedAs = await currentUser(database).catch(() => "");
    if (connectedAs === role) return;
    if (Date.now() > deadline) {
      throw new Error(`The pool did not reconnect as ${role}.`);
    }
    // eslint-disable-next-line no-await-in-loop
    await delay(200);
  }
}

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    // eslint-disable-next-line no-await-in-loop
    await delay(50);
  }
}
