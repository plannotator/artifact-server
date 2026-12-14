import {createHash, randomUUID} from "node:crypto";
import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

import {z} from "zod";
import {unstable_dev, type Unstable_DevWorker} from "wrangler";
import {afterAll, beforeAll, describe, expect, it} from "vitest";

const apiToken = "cloudflare-member-test-api-token-000000001";
const origin = "https://artifacts.example.test";
const contentDomain = "content.example.test";
const installationId = "cloudflare-member-test";
const seededAt = "2026-01-01T00:00:00.000Z";

const memberSchema = z.object({
  displayName: z.string(),
  email: z.string(),
  id: z.string(),
  role: z.enum(["administrator", "member"]),
  status: z.enum(["active", "inactive"]),
}).loose();
const memberEnvelopeSchema = z.object({member: memberSchema});
const memberListSchema = z.object({members: z.array(memberSchema)});
const apiKeySchema = z.object({
  id: z.string(),
  principalId: z.string(),
  revokedAt: z.string().nullable(),
  rotatedFromId: z.string().nullable(),
}).loose();
const issuedKeySchema = z.object({
  apiKey: apiKeySchema,
  token: z.string().startsWith("as_key_"),
});
const apiKeyListSchema = z.object({apiKeys: z.array(apiKeySchema)});
const uploadPlanSchema = z.object({
  commitUrl: z.url(),
  files: z.array(z.object({uploadUrl: z.url()})).length(1),
});
const artifactEnvelopeSchema = z.object({
  artifact: z.object({
    accessSetting: z.string(),
    currentVersionId: z.string(),
    id: z.string(),
    ownerPrincipalId: z.string().nullable(),
  }).loose(),
}).loose();
const failureSchema = z.object({error: z.object({code: z.string()}).loose()});

interface SeededMember {
  readonly csrf: string;
  readonly id: string;
  readonly session: string;
}

const firstAdministrator = seededMember("member_cf_first_administrator");
const secondAdministrator = seededMember("member_cf_second_administrator");
const reactivatedMember = seededMember("member_cf_reactivated");
const plainMember = seededMember("member_cf_plain");

let d1File: string;
let persistPath: string;
let worker: Unstable_DevWorker;

beforeAll(async () => {
  persistPath = await mkdtemp(join(tmpdir(), "artifact-server-cloudflare-members-"));
  worker = await startWorker(persistPath);
  const ready = await worker.fetch(`${origin}/ready`);
  if (ready.status !== 200) {
    throw new Error(`The Worker did not migrate D1: ${ready.status}`);
  }
  await worker.stop();
  d1File = await findD1DatabaseFile(persistPath);
  seedMembers(d1File);
  worker = await startWorker(persistPath);
}, 60_000);

afterAll(async () => {
  await worker.stop();
  await rm(persistPath, {force: true, recursive: true});
});

describe("Cloudflare D1 member administration", () => {
  it("reactivates a member without restoring sessions revoked by deactivation", async () => {
    expect(await sessionStatus(reactivatedMember)).toBe(200);
    const deactivated = await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}/deactivate`,
    );
    expect(deactivated.status).toBe(200);
    expect(await sessionStatus(reactivatedMember)).toBe(401);

    expect((await mutate(
      plainMember,
      `/api/v1/members/${reactivatedMember.id}/activate`,
    )).status).toBe(403);
    expect((await mutate(
      firstAdministrator,
      "/api/v1/members/member_cf_missing/activate",
    )).status).toBe(404);

    const activated = await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}/activate`,
    );
    expect(activated.status).toBe(200);
    expect(memberEnvelopeSchema.parse(await activated.json()).member.status)
      .toBe("active");
    expect(await sessionStatus(reactivatedMember)).toBe(401);
    expect((await listMembers(firstAdministrator)).find(({id}) =>
      id === reactivatedMember.id
    )?.status).toBe("active");
  });

  it("renames a member and refuses non-administrators, blank names, and unknown members", async () => {
    const renamed = await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}`,
      {displayName: "Corrected member name"},
      "PATCH",
    );
    expect(renamed.status).toBe(200);
    expect(memberEnvelopeSchema.parse(await renamed.json()).member.displayName)
      .toBe("Corrected member name");

    expect((await mutate(
      plainMember,
      `/api/v1/members/${reactivatedMember.id}`,
      {displayName: "Escalated name"},
      "PATCH",
    )).status).toBe(403);
    expect((await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}`,
      {displayName: "   "},
      "PATCH",
    )).status).toBe(422);
    expect((await mutate(
      firstAdministrator,
      "/api/v1/members/member_cf_missing",
      {displayName: "Nobody"},
      "PATCH",
    )).status).toBe(404);
    expect((await listMembers(firstAdministrator)).find(({id}) =>
      id === reactivatedMember.id
    )?.displayName).toBe("Corrected member name");
  });

  it("changes roles and never demotes the last active administrator from a stale isolate", async () => {
    expect((await mutate(
      plainMember,
      `/api/v1/members/${reactivatedMember.id}/role`,
      {role: "administrator"},
    )).status).toBe(403);
    expect((await mutate(
      firstAdministrator,
      `/api/v1/members/${firstAdministrator.id}/role`,
      {role: "member"},
    )).status).toBe(409);

    const promoted = await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}/role`,
      {role: "administrator"},
    );
    expect(promoted.status).toBe(200);
    expect(memberEnvelopeSchema.parse(await promoted.json()).member.role)
      .toBe("administrator");
    const demoted = await mutate(
      firstAdministrator,
      `/api/v1/members/${reactivatedMember.id}/role`,
      {role: "member"},
    );
    expect(demoted.status).toBe(200);
    expect(memberEnvelopeSchema.parse(await demoted.json()).member.role)
      .toBe("member");

    // Another isolate demotes the second administrator directly in D1. This
    // isolate's warmed session cache still authorizes it as an administrator,
    // so only the storage guard keeps it from demoting the last one.
    expect(await sessionStatus(secondAdministrator)).toBe(200);
    const database = new DatabaseSync(d1File);
    try {
      database.prepare(`
        UPDATE installation_members SET role = 'member'
        WHERE installation_id = ? AND id = ?
      `).run(installationId, secondAdministrator.id);
    } finally {
      database.close();
    }
    expect((await mutate(
      secondAdministrator,
      `/api/v1/members/${firstAdministrator.id}/role`,
      {role: "member"},
    )).status).toBe(409);
    const administrators = (await listMembers(firstAdministrator)).filter((
      {role, status},
    ) => role === "administrator" && status === "active");
    expect(administrators.map(({id}) => id)).toEqual([firstAdministrator.id]);
  });

  it("lets a signed-in member rotate only their own API keys, never through an API key", async () => {
    const issue = async (body: Record<string, string>) => {
      const response = await mutate(firstAdministrator, "/api/v1/api-keys", {
        capabilities: ["artifact:read"],
        expiresAt: "2099-01-01T00:00:00.000Z",
        ...body,
      });
      expect(response.status).toBe(201);
      return issuedKeySchema.parse(await response.json());
    };
    const ownKey = await issue({memberId: plainMember.id, name: "Plain laptop"});
    const otherKey = await issue({memberId: firstAdministrator.id, name: "Admin laptop"});
    const serviceKey = await issue({name: "Release bot"});

    expect((await listApiKeys(plainMember)).map(({id}) => id))
      .toEqual([ownKey.apiKey.id]);
    const hiddenKeys = [otherKey.apiKey.id, serviceKey.apiKey.id];
    expect(await Promise.all(hiddenKeys.map(async (keyId) =>
      (await mutate(plainMember, `/api/v1/api-keys/${keyId}/rotate`)).status
    ))).toEqual([404, 404]);
    const selfRotation = await worker.fetch(
      `${origin}/api/v1/api-keys/${ownKey.apiKey.id}/rotate`,
      {headers: {Authorization: `Bearer ${ownKey.token}`}, method: "POST"},
    );
    expect(selfRotation.status).toBe(403);

    const rotated = await mutate(
      plainMember,
      `/api/v1/api-keys/${ownKey.apiKey.id}/rotate`,
    );
    expect(rotated.status).toBe(201);
    const replacement = issuedKeySchema.parse(await rotated.json());
    expect(replacement.apiKey).toMatchObject({
      principalId: plainMember.id,
      revokedAt: null,
      rotatedFromId: ownKey.apiKey.id,
    });
    expect(await bearerStatus(ownKey.token)).toBe(401);
    expect(await bearerStatus(replacement.token)).toBe(200);
    expect((await listApiKeys(firstAdministrator)).map(({id}) => id).toSorted())
      .toEqual([
        otherKey.apiKey.id,
        ownKey.apiKey.id,
        replacement.apiKey.id,
        serviceKey.apiKey.id,
      ].toSorted());
  });
});

describe("Cloudflare D1 restricted artifacts", () => {
  it("VIS-002: protects restricted artifacts from stale access changes and lets an administrator transfer ownership", async () => {
    const published = await publishArtifact("cloudflare-restricted-handover-0001");
    const restricted = await artifactMutation(
      firstAdministrator,
      `/api/v1/artifacts/${published.id}/access`,
      {accessSetting: "restricted", expectedCurrentVersionId: published.currentVersionId},
      "PATCH",
    );
    expect(restricted.status).toBe(200);
    const stale = await artifactMutation(
      firstAdministrator,
      `/api/v1/artifacts/${published.id}/access`,
      {
        accessSetting: "public_link",
        expectedAccessSetting: "account_required",
        expectedCurrentVersionId: published.currentVersionId,
      },
      "PATCH",
    );
    expect(stale.status).toBe(409);
    expect(failureSchema.parse(await stale.json()).error.code).toBe("ARTIFACT_MUTATION_CONFLICT");
    expect((await readArtifact(plainMember, published.id)).status).toBe(404);
    const kept = await readArtifact(firstAdministrator, published.id);
    expect(kept.status).toBe(200);
    expect(artifactEnvelopeSchema.parse(await kept.json()).artifact.accessSetting)
      .toBe("restricted");

    const refused = await artifactMutation(
      firstAdministrator,
      `/api/v1/artifacts/${published.id}/owner`,
      {expectedCurrentVersionId: published.currentVersionId, ownerPrincipalId: "member_cf_missing"},
      "PUT",
    );
    expect(refused.status).toBe(404);
    expect(failureSchema.parse(await refused.json()).error.code).toBe("IDENTITY_NOT_FOUND");
    const outsider = await artifactMutation(
      plainMember,
      `/api/v1/artifacts/${published.id}/owner`,
      {expectedCurrentVersionId: published.currentVersionId, ownerPrincipalId: plainMember.id},
      "PUT",
    );
    expect(outsider.status).toBe(404);

    const handedOver = await artifactMutation(
      firstAdministrator,
      `/api/v1/artifacts/${published.id}/owner`,
      {expectedCurrentVersionId: published.currentVersionId, ownerPrincipalId: plainMember.id},
      "PUT",
    );
    expect(handedOver.status).toBe(200);
    const owned = await readArtifact(plainMember, published.id);
    expect(owned.status).toBe(200);
    expect(artifactEnvelopeSchema.parse(await owned.json()).artifact).toMatchObject({
      accessSetting: "restricted",
      ownerPrincipalId: plainMember.id,
    });
    expect((await readArtifact(secondAdministrator, published.id)).status).toBe(200);
  }, 60_000);

  it("VIS-002: a saved restricted access change still replays as restricted after the review-mode rebuild upgrades D1", async () => {
    const published = await publishArtifact("cloudflare-restricted-replay-0001");
    const idempotencyKey = "cloudflare-restricted-replay-access";
    const restrict = () => artifactMutation(
      firstAdministrator,
      `/api/v1/artifacts/${published.id}/access`,
      {accessSetting: "restricted", expectedCurrentVersionId: published.currentVersionId},
      "PATCH",
      idempotencyKey,
    );
    expect((await restrict()).status).toBe(200);
    await worker.stop();

    // A database that recorded the restricted flag before it gained review
    // modes: the owner change first shipped as D1 revision 10, ahead of the
    // review-mode revision, so the upgrade rebuilds idempotency_records over a
    // table that already holds saved restricted flags.
    const database = new DatabaseSync(d1File);
    try {
      database.exec(`
        ALTER TABLE artifacts DROP COLUMN review_mode;
        ALTER TABLE idempotency_records DROP COLUMN review_mode;
        UPDATE artifact_server_schema SET version = 10 WHERE component = 'runtime';
      `);
      expect(savedRestriction(database, idempotencyKey)).toBe(1);
    } finally {
      database.close();
    }

    worker = await startWorker(persistPath);
    const replay = await restrict();
    expect(replay.status).toBe(200);
    expect(z.object({
      artifact: z.object({accessSetting: z.string()}).loose(),
      replayed: z.boolean(),
    }).loose().parse(await replay.json())).toMatchObject({
      artifact: {accessSetting: "restricted"},
      replayed: true,
    });
    const upgraded = new DatabaseSync(d1File, {readOnly: true});
    try {
      expect(savedRestriction(upgraded, idempotencyKey)).toBe(1);
      const columns = z.array(z.object({name: z.string()})).parse(
        upgraded.prepare("PRAGMA table_info(idempotency_records)").all(),
      ).map(({name}) => name);
      expect(columns.filter((name) => name === "restricted")).toHaveLength(1);
      expect(columns).toContain("review_mode");
    } finally {
      upgraded.close();
    }
    expect((await readArtifact(plainMember, published.id)).status).toBe(404);
  }, 90_000);
});

function savedRestriction(database: DatabaseSync, idempotencyKey: string): number {
  return z.object({restricted: z.number()}).parse(database.prepare(
    "SELECT restricted FROM idempotency_records WHERE idempotency_key = ?",
  ).get(idempotencyKey)).restricted;
}

function readArtifact(member: SeededMember, artifactId: string) {
  return worker.fetch(`${origin}/api/v1/artifacts/${artifactId}`, {
    headers: {Cookie: sessionCookie(member)},
  });
}

function artifactMutation(
  member: SeededMember,
  path: string,
  body: Readonly<Record<string, string>>,
  method: "PATCH" | "PUT",
  idempotencyKey: string = randomUUID(),
) {
  return worker.fetch(`${origin}${path}`, {
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      Cookie: sessionCookie(member),
      "Idempotency-Key": idempotencyKey,
      Origin: origin,
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      "X-CSRF-Token": member.csrf,
    },
    method,
  });
}

async function publishArtifact(
  idempotencyKey: string,
): Promise<{readonly currentVersionId: string; readonly id: string}> {
  const bytes = new TextEncoder().encode("<h1>Handover</h1>");
  const bearer = {Authorization: `Bearer ${apiToken}`};
  const createUpload = await worker.fetch(`${origin}/api/v1/uploads`, {
    body: JSON.stringify({
      entryPath: "index.html",
      files: [{
        mediaType: "text/html; charset=utf-8",
        path: "index.html",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
      }],
    }),
    headers: {...bearer, "Content-Type": "application/json"},
    method: "POST",
  });
  expect(createUpload.status).toBe(201);
  const plan = uploadPlanSchema.parse(await createUpload.json());
  const file = plan.files[0];
  if (file === undefined) throw new Error("The upload plan is empty.");
  expect((await worker.fetch(file.uploadUrl, {
    body: bytes,
    headers: bearer,
    method: "PUT",
  })).status).toBe(200);
  const committed = await worker.fetch(plan.commitUrl, {
    body: JSON.stringify({target: {
      accessSetting: "account_required",
      kind: "new_artifact",
      name: "Handover",
      tags: [],
    }}),
    headers: {
      ...bearer,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    method: "POST",
  });
  expect(committed.status).toBe(201);
  return artifactEnvelopeSchema.parse(await committed.json()).artifact;
}

function seededMember(id: string): SeededMember {
  return {
    csrf: `${randomUUID()}${randomUUID()}`,
    id,
    session: `${randomUUID()}${randomUUID()}`,
  };
}

function seedMembers(databaseFile: string): void {
  const database = new DatabaseSync(databaseFile);
  try {
    const insertMember = database.prepare(`
      INSERT INTO installation_members (
        id, installation_id, email, display_name, role, status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
    `);
    const insertSession = database.prepare(`
      INSERT INTO application_sessions (
        id, installation_id, member_id, token_digest, csrf_digest,
        created_at, expires_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, '2099-01-01T00:00:00.000Z', NULL)
    `);
    const members = [
      [firstAdministrator, "administrator@example.test", "First administrator", "administrator"],
      [secondAdministrator, "second-administrator@example.test", "Second administrator", "administrator"],
      [reactivatedMember, "reactivated@example.test", "Reactivated member", "member"],
      [plainMember, "plain@example.test", "Plain member", "member"],
    ] as const;
    for (const [member, email, displayName, role] of members) {
      insertMember.run(
        member.id,
        installationId,
        email,
        displayName,
        role,
        seededAt,
        seededAt,
      );
      insertSession.run(
        `session_${member.id}`,
        installationId,
        member.id,
        digest(member.session),
        digest(member.csrf),
        seededAt,
      );
    }
  } finally {
    database.close();
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sessionCookie(member: SeededMember): string {
  return `__Host-artifact_session=${member.session}; __Host-artifact_csrf=${member.csrf}`;
}

async function sessionStatus(member: SeededMember): Promise<number> {
  const response = await worker.fetch(`${origin}/api/v1/session`, {
    headers: {Cookie: sessionCookie(member)},
  });
  return response.status;
}

async function listApiKeys(
  member: SeededMember,
): Promise<z.infer<typeof apiKeySchema>[]> {
  const response = await worker.fetch(`${origin}/api/v1/api-keys`, {
    headers: {Cookie: sessionCookie(member)},
  });
  expect(response.status).toBe(200);
  return apiKeyListSchema.parse(await response.json()).apiKeys;
}

async function bearerStatus(token: string): Promise<number> {
  const response = await worker.fetch(`${origin}/api/v1/artifacts`, {
    headers: {Authorization: `Bearer ${token}`},
  });
  return response.status;
}

async function listMembers(
  member: SeededMember,
): Promise<z.infer<typeof memberSchema>[]> {
  const response = await worker.fetch(`${origin}/api/v1/members`, {
    headers: {Cookie: sessionCookie(member)},
  });
  expect(response.status).toBe(200);
  return memberListSchema.parse(await response.json()).members;
}

function mutate(
  member: SeededMember,
  path: string,
  body?: Readonly<Record<string, string | readonly string[]>>,
  method: "PATCH" | "POST" = "POST",
) {
  const headers = {
    Cookie: sessionCookie(member),
    Origin: origin,
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    "X-CSRF-Token": member.csrf,
  };
  if (body === undefined) {
    return worker.fetch(`${origin}${path}`, {headers, method});
  }
  return worker.fetch(`${origin}${path}`, {
    body: JSON.stringify(body),
    headers: {...headers, "Content-Type": "application/json"},
    method,
  });
}

async function findD1DatabaseFile(directory: string): Promise<string> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const found = entries
    .filter((entry) =>
      entry.isFile() && entry.name.endsWith(".sqlite") &&
      entry.parentPath.includes("D1")
    )
    .map((entry) => join(entry.parentPath, entry.name))
    .find((candidate) => {
      const database = new DatabaseSync(candidate, {readOnly: true});
      try {
        return database.prepare(`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name = 'installation_members'
        `).get() !== undefined;
      } finally {
        database.close();
      }
    });
  if (found === undefined) {
    throw new Error("The Worker did not persist a local D1 database file.");
  }
  return found;
}

function startWorker(persistenceDirectory: string): Promise<Unstable_DevWorker> {
  return unstable_dev("src/worker.ts", {
    bundle: true,
    config: "wrangler.test.jsonc",
    compatibilityDate: "2026-08-15",
    compatibilityFlags: ["nodejs_compat"],
    experimental: {
      d1Databases: [{
        binding: "ARTIFACT_SERVER_D1_DATABASE",
        database_id: "artifact-server-test-d1",
        database_name: "artifact-server-test-d1",
      }],
      disableExperimentalWarning: true,
      disableDevRegistry: true,
      testScheduled: true,
      watch: false,
    },
    inspect: false,
    local: true,
    logLevel: "error",
    persist: true,
    persistTo: persistenceDirectory,
    r2: [{
      binding: "ARTIFACT_SERVER_R2_BUCKET",
      bucket_name: "artifact-server-test-r2",
    }],
    vars: {
      ARTIFACT_SERVER_API_TOKEN: apiToken,
      ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL: "administrator@example.test",
      ARTIFACT_SERVER_CONTENT_DOMAIN: contentDomain,
      ARTIFACT_SERVER_INSTALLATION_ID: installationId,
      ARTIFACT_SERVER_OIDC_CLIENT_ID: "cloudflare-member-test",
      ARTIFACT_SERVER_OIDC_ISSUER: "https://identity.example.test",
      ARTIFACT_SERVER_ORIGIN: origin,
      ARTIFACT_SERVER_QUALIFICATION_MODE: "enabled",
      ARTIFACT_SERVER_REQUEST_LOG_SAMPLE_RATE: "0",
    },
  });
}
