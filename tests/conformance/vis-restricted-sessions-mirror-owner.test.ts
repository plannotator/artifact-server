import {mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  defaultGitHistoryFileCopyBytes,
  defaultGitHistoryVersionCopyBytes,
} from "../../src/git-history/git-history-capability.js";
import type {GitHistoryProviderHealthProbe} from
  "../../src/git-history/git-history-provider-health.js";
import type {NodeGitHistoryConfiguration} from
  "../../src/git-history/node-git-history-configuration.js";
import {RecordingGitHistoryProvider} from "../support/git-history-provider.js";
import {publishVersion} from "../support/publishing.js";
import {
  type Actor,
  errorSchema,
  type KeyActor,
  observe,
  RestrictedAccessClient,
  type TestArtifact,
  unknownArtifactId,
} from "../support/restricted-access.js";
import {
  createTestInstallation,
  fetchVersion,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const bootstrapSchema = z.object({bootstrapUrl: z.string().min(1)}).loose();
const previewLeaseSchema = z.object({baseUrl: z.url()}).loose();
const linkedSchema = z.object({
  artifact: z.object({id: z.string()}).loose(),
  links: z.object({live: z.string().min(1)}).loose(),
}).loose();
const actionPageSchema = z.object({
  actions: z.array(z.object({
    action: z.string(),
    principalId: z.string(),
  }).loose()),
}).loose();
const estimateSchema = z.object({
  estimate: z.object({repositories: z.number().int()}).loose(),
}).loose();

/** One content_sessions row, kept to put back after a switch deletes it. */
type StoredSessionRow = Readonly<Record<string, string>>;

describe("restricted artifacts: issued sessions, the Git mirror, and owners who leave", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let client: RestrictedAccessClient;
  let ada: KeyActor;
  let ben: KeyActor;
  let sourceRoot: string;
  let provider: RecordingGitHistoryProvider;

  beforeEach(async () => {
    installation = await createTestInstallation();
    sourceRoot = await realpath(await mkdtemp(path.join(tmpdir(), "vis-sources-")));
    provider = new RecordingGitHistoryProvider();
    server = await startTestServer(installation, {
      gitHistory: configuredGitHistory(),
      gitHistoryHealthProbe: availableHealthProbe,
      gitHistoryProvider: provider,
      linkRoots: [sourceRoot],
      linkedFiles: "on",
    });
    client = await RestrictedAccessClient.start(server, installation);
    ada = await client.member("Ada", "ada@example.test");
    ben = await client.member("Ben", "ben@example.test");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
    await rm(sourceRoot, {force: true, recursive: true});
  });

  test("VIS-003-B: the owner's and an administrator's content sessions, Review leases, and live sessions keep serving a restricted artifact", async () => {
    expect.hasAssertions();
    const draft = await client.publish(ada, installation, "Ada's draft", "restricted");
    const linked = await link(ada, "notes.md", "# Ada's notes\n");
    await restrict(ada, linked.artifact.id);

    for (const holder of [ada, client.administrator] as const) {
      // eslint-disable-next-line no-await-in-loop
      const cookie = await openContent(holder, draft.artifact.id);
      // eslint-disable-next-line no-await-in-loop
      const page = await fetchVersion(server, draft.versionUrl, "GET", {Cookie: cookie});
      expect(page.status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect(await page.text()).toContain("Ada's draft");

      // eslint-disable-next-line no-await-in-loop
      const lease = await openPreviewLease(holder, draft.artifact);
      // eslint-disable-next-line no-await-in-loop
      expect((await fetchVersion(server, lease)).status).toBe(200);

      // eslint-disable-next-line no-await-in-loop
      const liveCookie = await openLive(holder, linked.artifact.id);
      // eslint-disable-next-line no-await-in-loop
      const live = await fetchVersion(server, linked.links.live, "GET", {Cookie: liveCookie});
      expect(live.status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect(await live.text()).toContain("Ada's notes");
    }
  });

  test("VIS-003-F: sessions issued to other members stop serving once an artifact is restricted, even if a row survives, and no embedding or linked path reaches it", async () => {
    expect.hasAssertions();
    const page = await client.publish(ada, installation, "Ada's page", "account_required");
    const linked = await link(ada, "plan.md", "# Ada's plan\n");

    // Ben opens everything while it is shared.
    const benCookie = await openContent(ben, page.artifact.id);
    const benLease = await openPreviewLease(ben, page.artifact);
    const benLive = await openLive(ben, linked.artifact.id);
    expect((await fetchVersion(server, page.versionUrl, "GET", {Cookie: benCookie})).status)
      .toBe(200);
    expect((await fetchVersion(server, benLease)).status).toBe(200);
    expect((await fetchVersion(server, linked.links.live, "GET", {Cookie: benLive})).status)
      .toBe(200);
    const surviving = sessionRows(ben.id);
    expect(surviving.length).toBeGreaterThanOrEqual(3);

    await restrict(ada, page.artifact.id);
    await restrict(ada, linked.artifact.id);
    // Put Ben's rows back, as if they were written just after the switch.
    restoreSessionRows(surviving);

    expect((await fetchVersion(server, page.versionUrl, "GET", {Cookie: benCookie})).status)
      .toBe(401);
    expect((await fetchVersion(server, benLease)).status).toBe(401);
    expect((await fetchVersion(server, linked.links.live, "GET", {Cookie: benLive})).status)
      .toBe(401);

    // Linked-artifact operations answer like an unknown artifact.
    const linkedOperations = [
      ["POST", "/live-sessions", undefined],
      ["POST", "/capture", {expectedCurrentVersionId: "ver_unknown"}],
      ["PUT", "/source", {expectedSha256: "0".repeat(64), path: path.join(sourceRoot, "plan.md")}],
    ] as const;
    const linkedAnswers = await Promise.all(linkedOperations.map(
      async ([method, suffix, body]) => ({
        hidden: await observe(await client.api(
          ben,
          method,
          `/api/v1/artifacts/${linked.artifact.id}${suffix}`,
          body,
        )),
        suffix,
        unknown: await observe(await client.api(
          ben,
          method,
          `/api/v1/artifacts/${unknownArtifactId}${suffix}`,
          body,
        )),
      }),
    ));
    expect(linkedAnswers.map(({hidden, suffix}) => [suffix, hidden.status]))
      .toEqual(linkedAnswers.map(({suffix, unknown}) => [suffix, unknown.status]));
    expect(linkedAnswers.map(({hidden}) => errorSchema.parse(JSON.parse(hidden.body)).error.code))
      .toEqual(linkedAnswers.map(({unknown}) => errorSchema.parse(JSON.parse(unknown.body)).error.code));

    // A shared page that embeds the restricted page's content URL gives Ben no way in.
    const embedding = await client.publish(
      ben,
      installation,
      `Embeds <iframe src="${page.versionUrl}"></iframe>`,
      "account_required",
    );
    const embeddingCookie = await openContent(ben, embedding.artifact.id);
    expect((await fetchVersion(server, page.versionUrl, "GET", {Cookie: embeddingCookie})).status)
      .toBe(401);
    const embeddingLease = await openPreviewLease(ben, embedding.artifact);
    expect((await fetchVersion(server, new URL(
      `/${encodeURIComponent(new URL(page.versionUrl).hostname)}`,
      embeddingLease,
    ).toString())).status).not.toBe(200);
    expect((await client.api(ben, "POST", `/api/v1/artifacts/${page.artifact.id}/content-sessions`)).status)
      .toBe(404);
  });

  test("VIS-004-B: shared artifacts are mirrored to Git history while restricted artifacts never leave the server", async () => {
    expect.hasAssertions();
    await enableGitHistory();
    const shared = await client.publish(ada, installation, "Shared plan", "account_required");
    const restricted = await client.publish(ada, installation, "Private plan", "restricted");
    await publishVersion(server, as(ada), {
      artifactId: restricted.artifact.id,
      content: "Private plan, second draft",
      expectedCurrentVersionId: restricted.artifact.currentVersionId,
      idempotencyKey: "vis-004-b-private-version",
      projectId: restricted.artifact.projectId,
    });

    await expect.poll(() => provider.commits.has(shared.artifact.id), {timeout: 8_000})
      .toBe(true);
    // Give the worker time to reach anything else it would have pushed.
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    expect(provider.repositories.has(restricted.artifact.id)).toBe(false);
    expect(provider.commitRequests.map(({metadata}) => metadata.artifactId))
      .not.toContain(restricted.artifact.id);

    const estimate = await client.api(
      client.administrator,
      "POST",
      "/api/v1/projects/prj_default/git-history/estimate",
    );
    expect(estimateSchema.parse(await estimate.json()).estimate.repositories).toBe(1);

    expect((await cloneToken(ada, shared.artifact.id)).status).toBe(201);
    const ownerClone = await cloneToken(ada, restricted.artifact.id);
    expect(ownerClone.status).toBe(404);
  });

  test("VIS-004-F: restricting a mirrored artifact deletes its pushed history, and nothing more is pushed even after it is shared again", async () => {
    expect.hasAssertions();
    await enableGitHistory();
    const page = await client.publish(ada, installation, "Mirrored plan", "account_required");
    await expect.poll(() => provider.commits.has(page.artifact.id), {timeout: 8_000})
      .toBe(true);
    expect((await cloneToken(ben, page.artifact.id)).status).toBe(201);
    const createdBefore = provider.createCalls;

    await restrict(ada, page.artifact.id);
    await expect.poll(() => provider.repositories.has(page.artifact.id), {timeout: 8_000})
      .toBe(false);

    const later = await publishVersion(server, as(ada), {
      artifactId: page.artifact.id,
      content: "Restricted second version",
      expectedCurrentVersionId: page.artifact.currentVersionId,
      idempotencyKey: "vis-004-f-restricted-version",
      projectId: page.artifact.projectId,
    });
    expect((await client.api(ada, "PATCH", `/api/v1/artifacts/${page.artifact.id}/access`, {
      accessSetting: "account_required",
      expectedCurrentVersionId: later.body.version.id,
    })).status).toBe(200);
    await publishVersion(server, as(ada), {
      artifactId: page.artifact.id,
      content: "Shared again",
      expectedCurrentVersionId: later.body.version.id,
      idempotencyKey: "vis-004-f-shared-again",
      projectId: page.artifact.projectId,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    expect(provider.repositories.has(page.artifact.id)).toBe(false);
    expect(provider.createCalls).toBe(createdBefore);
    expect(provider.commitRequests.filter(({metadata}) =>
      metadata.artifactId === page.artifact.id
    )).toHaveLength(1);

    // While it was restricted, a member's clone request matched an unknown artifact.
    await restrict(ada, page.artifact.id);
    const [hidden, unknown] = await Promise.all([
      cloneToken(ben, page.artifact.id),
      cloneToken(ben, unknownArtifactId),
    ]);
    expect(await observe(hidden)).toEqual(await observe(unknown));
  });

  test("VIS-005-B: an administrator still sees a deactivated owner's restricted artifact and hands it to another member", async () => {
    expect.hasAssertions();
    const draft = await client.publish(ada, installation, "Ada's handover", "restricted");
    await setMemberActive(ada, false);

    const kept = await client.read(client.administrator, draft.artifact.id);
    expect(kept).toMatchObject({accessSetting: "restricted", ownerPrincipalId: ada.id});
    expect(await client.listedNames(client.administrator)).toContain("Ada's handover");

    const transferred = await client.api(
      client.administrator,
      "PUT",
      `/api/v1/artifacts/${draft.artifact.id}/owner`,
      {expectedCurrentVersionId: kept.currentVersionId, ownerPrincipalId: ben.id},
    );
    expect(transferred.status).toBe(200);
    expect((await client.read(ben, draft.artifact.id))).toMatchObject({
      accessSetting: "restricted",
      ownerPrincipalId: ben.id,
    });
    expect(await client.listedNames(ben)).toContain("Ada's handover");
    expect((await client.api(ben, "PATCH", `/api/v1/artifacts/${draft.artifact.id}/access`, {
      accessSetting: "account_required",
      expectedCurrentVersionId: kept.currentVersionId,
    })).status).toBe(200);

    const history = await client.api(client.administrator, "GET", `/api/v1/artifacts/${draft.artifact.id}/actions`);
    expect(actionPageSchema.parse(await history.json()).actions
      .filter(({action}) => action === "change_access")
      .map(({principalId}) => principalId)).toEqual(expect.arrayContaining([ben.id]));
  });

  test("VIS-005-F: only an administrator moves ownership, only to an active member, and a deactivated owner keeps no access", async () => {
    expect.hasAssertions();
    const draft = await client.publish(ada, installation, "Ada's private plan", "restricted");
    const versionId = draft.artifact.currentVersionId;
    const service = await client.issueKey(null, "Release bot");
    const cara = await client.member("Cara", "cara@example.test");
    await setMemberActive(cara, false);
    const adaCookie = await openContent(ada, draft.artifact.id);

    const ownTransfer = await client.api(ada, "PUT", `/api/v1/artifacts/${draft.artifact.id}/owner`, {
      expectedCurrentVersionId: versionId,
      ownerPrincipalId: ben.id,
    });
    expect(ownTransfer.status).toBe(403);
    const outsiderTransfer = await client.api(ben, "PUT", `/api/v1/artifacts/${draft.artifact.id}/owner`, {
      expectedCurrentVersionId: versionId,
      ownerPrincipalId: ben.id,
    });
    expect(outsiderTransfer.status).toBe(404);
    const targets = [service.id, cara.id, "member_00000000-0000-4000-8000-000000000000"];
    const refusals = await Promise.all(targets.map(async (target) => {
      const refused = await client.api(client.administrator, "PUT", `/api/v1/artifacts/${draft.artifact.id}/owner`, {
        expectedCurrentVersionId: versionId,
        ownerPrincipalId: target,
      });
      return [refused.status, errorSchema.parse(await refused.json()).error.code] as const;
    }));
    expect(refusals).toEqual(targets.map(() => [404, "IDENTITY_NOT_FOUND"]));
    expect((await client.read(client.administrator, draft.artifact.id)).ownerPrincipalId)
      .toBe(ada.id);

    // Deactivation exposes nothing: members still cannot see it, and the
    // owner's own open content session stops serving.
    const surviving = sessionRows(ada.id);
    await setMemberActive(ada, false);
    restoreSessionRows(surviving);
    expect((await fetchVersion(server, draft.versionUrl, "GET", {Cookie: adaCookie})).status)
      .toBe(401);
    expect((await client.api(ada, "GET", `/api/v1/artifacts/${draft.artifact.id}`)).status)
      .toBe(401);
    expect((await client.api(ben, "GET", `/api/v1/artifacts/${draft.artifact.id}`)).status)
      .toBe(404);
    expect(await client.listedNames(ben)).not.toContain("Ada's private plan");

    // After the handover, the former owner sees nothing even once reactivated.
    expect((await client.api(client.administrator, "PUT", `/api/v1/artifacts/${draft.artifact.id}/owner`, {
      expectedCurrentVersionId: versionId,
      ownerPrincipalId: ben.id,
    })).status).toBe(200);
    await setMemberActive(ada, true);
    const adaAgain = await client.issueKey(ada.memberId, "Ada's new key");
    expect((await client.api(adaAgain, "GET", `/api/v1/artifacts/${draft.artifact.id}`)).status)
      .toBe(404);
  });

  function as(actor: KeyActor): TestInstallation {
    return {...installation, apiToken: actor.token};
  }

  async function restrict(actor: Actor, artifactId: string): Promise<void> {
    const current = await client.read(actor, artifactId);
    const response = await client.api(actor, "PATCH", `/api/v1/artifacts/${artifactId}/access`, {
      accessSetting: "restricted",
      expectedCurrentVersionId: current.currentVersionId,
    });
    expect(response.status).toBe(200);
  }

  async function openContent(actor: Actor, artifactId: string): Promise<string> {
    const issued = await client.api(actor, "POST", `/api/v1/artifacts/${artifactId}/content-sessions`);
    expect(issued.status).toBe(201);
    const exchanged = await fetchVersion(
      server,
      bootstrapSchema.parse(await issued.json()).bootstrapUrl,
    );
    expect(exchanged.status).toBe(200);
    return contentCookie(exchanged);
  }

  async function openPreviewLease(actor: Actor, artifact: TestArtifact): Promise<string> {
    const issued = await client.api(
      actor,
      "POST",
      `/api/v1/artifacts/${artifact.id}/versions/${artifact.currentVersionId}/preview-leases`,
    );
    expect(issued.status).toBe(201);
    return previewLeaseSchema.parse(await issued.json()).baseUrl;
  }

  async function openLive(actor: Actor, artifactId: string): Promise<string> {
    const issued = await client.api(actor, "POST", `/api/v1/artifacts/${artifactId}/live-sessions`);
    expect(issued.status).toBe(201);
    const exchanged = await fetchVersion(
      server,
      bootstrapSchema.parse(await issued.json()).bootstrapUrl,
    );
    expect(exchanged.status).toBe(200);
    return contentCookie(exchanged);
  }

  async function link(
    actor: KeyActor,
    fileName: string,
    content: string,
  ): Promise<z.infer<typeof linkedSchema>> {
    const source = path.join(sourceRoot, fileName);
    await writeFile(source, content);
    const response = await client.api(actor, "POST", "/api/v1/artifacts/link", {path: source});
    expect(response.status).toBe(201);
    return linkedSchema.parse(await response.json());
  }

  async function setMemberActive(actor: KeyActor, active: boolean): Promise<void> {
    const response = await client.api(
      client.administrator,
      "POST",
      `/api/v1/members/${actor.memberId ?? ""}/${active ? "activate" : "deactivate"}`,
    );
    expect(response.status).toBe(200);
  }

  async function enableGitHistory(): Promise<void> {
    await expect.poll(async () => {
      const response = await client.api(client.administrator, "GET", "/api/v1/session");
      const session = z.object({
        capabilities: z.object({
          gitHistory: z.object({providerState: z.string()}).loose(),
        }).loose(),
      }).loose().parse(await response.json());
      return session.capabilities.gitHistory.providerState;
    }, {timeout: 5_000}).toBe("available");
    const response = await client.api(
      client.administrator,
      "PUT",
      "/api/v1/projects/prj_default/git-history",
      {confirmEstimate: true, enabled: true},
    );
    expect(response.status).toBe(200);
  }

  function cloneToken(actor: Actor, artifactId: string): Promise<Response> {
    return fetch(new URL(
      `/api/v1/projects/prj_default/artifacts/${artifactId}/history/clone-token`,
      server.baseUrl,
    ), {
      body: JSON.stringify({ttlSeconds: 60}),
      headers: client.headersFor(actor, {json: true}),
      method: "POST",
    });
  }

  function sessionRows(principalId: string): readonly StoredSessionRow[] {
    const database = openDatabase();
    try {
      return z.array(z.record(z.string(), z.string())).parse(database.prepare(
        "SELECT * FROM content_sessions WHERE principal_id = ?",
      ).all(principalId));
    } finally {
      database.close();
    }
  }

  function restoreSessionRows(rows: readonly StoredSessionRow[]): void {
    const database = openDatabase();
    try {
      for (const row of rows) {
        const columns = Object.keys(row);
        database.prepare(
          `INSERT OR IGNORE INTO content_sessions (${columns.join(", ")})
           VALUES (${columns.map(() => "?").join(", ")})`,
        ).run(...columns.map((column) => row[column] ?? null));
      }
    } finally {
      database.close();
    }
  }

  function openDatabase(): DatabaseSync {
    return new DatabaseSync(path.join(installation.dataDirectory, "artifact-server.db"));
  }
});

function contentCookie(response: Response): string {
  const cookie = response.headers.getSetCookie().find((value) =>
    value.includes("artifact_content=")
  );
  if (cookie === undefined) throw new Error("No content cookie was set.");
  return cookie.split(";")[0] ?? "";
}

const availableHealthProbe: GitHistoryProviderHealthProbe = {
  check: () => Effect.succeed({state: "available"}),
};

function configuredGitHistory(): Extract<
  NodeGitHistoryConfiguration,
  {readonly _tag: "CloudflareArtifactsRest"}
> {
  return {
    _tag: "CloudflareArtifactsRest",
    apiToken: Redacted.make("restricted-mirror-test-token"),
    capability: {
      limits: {
        fileCopyBytes: defaultGitHistoryFileCopyBytes,
        logicalCopiedBytes: 0,
        logicalReservedBytes: 0,
        storageBudgetBytes: null,
        versionCopyBytes: defaultGitHistoryVersionCopyBytes,
      },
      provider: "cloudflare-artifacts",
      providerState: "checking",
    },
    identity: {
      accountId: "restricted-mirror-account",
      namespace: "restricted-mirror-namespace",
      provider: "cloudflare-artifacts",
    },
    issues: [],
  };
}
