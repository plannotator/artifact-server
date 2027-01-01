import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

import type {D1Database} from "@cloudflare/workers-types";
import {getPlatformProxy, type PlatformProxy} from "wrangler";
import {afterEach, beforeEach, describe, expect, it} from "vitest";

import {
  commentThreadStates,
  defaultProjectId,
  type CommentAuthor,
} from "../../../src/core/model.js";
import {createD1ArtifactRepository} from "../src/d1-artifact-repository.js";
import {migrateD1} from "../src/d1-migrations.js";
import {CLOUDFLARE_COMPATIBILITY_DATE} from "../src/deployment-input.js";

interface D1TestBindings {
  readonly ARTIFACT_SERVER_D1_DATABASE: D1Database;
}

const installationId = "cloudflare-comment-clear-test";
const artifactId = "art_comment_clear";
const versionId = "ver_comment_clear";
const createdAt = "2026-08-27T10:00:00.000Z";
const changedAt = "2026-08-27T10:01:00.000Z";
const reviewer: CommentAuthor = {
  authorizedByPrincipalId: null,
  displayName: "Reviewer",
  principalId: "human:reviewer",
  principalKind: "human",
};

let configDirectory: string;
let database: D1Database;
let platform: PlatformProxy<D1TestBindings>;
let repository: ReturnType<typeof createD1ArtifactRepository>;

beforeEach(async () => {
  configDirectory = await mkdtemp(
    join(tmpdir(), "artifact-server-cloudflare-comment-clear-"),
  );
  const configPath = join(configDirectory, "wrangler.json");
  await writeFile(configPath, JSON.stringify({
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    d1_databases: [{
      binding: "ARTIFACT_SERVER_D1_DATABASE",
      database_id: "artifact-server-comment-clear-test",
      database_name: "artifact-server-comment-clear-test",
    }],
    name: "artifact-server-comment-clear-test",
  }));
  platform = await getPlatformProxy<D1TestBindings>({
    configPath,
    persist: false,
    remoteBindings: false,
  });
  database = platform.env.ARTIFACT_SERVER_D1_DATABASE;
  await migrateD1(database, installationId);
  await database.batch([
    database.prepare(`
      INSERT INTO artifacts (
        id, project_id, name, search_name, access_setting,
        current_version_id, created_at
      ) VALUES (?, ?, 'Report', 'report', 'account_required', ?, ?)
    `).bind(artifactId, defaultProjectId, versionId, createdAt),
    database.prepare(`
      INSERT INTO versions (
        id, project_id, artifact_id, number, manifest_digest, entry_path,
        routing_mode, content_token, publisher_principal_id, created_at
      ) VALUES (?, ?, ?, 1, 'digest', 'index.html', 'static', 'token', ?, ?)
    `).bind(
      versionId,
      defaultProjectId,
      artifactId,
      reviewer.principalId,
      createdAt,
    ),
  ]);
  repository = createD1ArtifactRepository(database, installationId);
}, 60_000);

afterEach(async () => {
  await platform.dispose();
  await rm(configDirectory, {force: true, recursive: true});
});

describe("Cloudflare D1 bulk clear beside other comment writes", () => {
  it("keeps every comment that a send took after the clear listed them", async () => {
    const sentIds = ["thr_sent_first", "thr_sent_second"];
    await Promise.all([...sentIds, "thr_unsent"].map(openThread));
    await repository.createReply({
      artifactId,
      author: reviewer,
      body: "A reply that stays with its comment.",
      createdAt,
      id: "rpl_sent",
      idempotencyKey: "reply-sent",
      projectId: defaultProjectId,
      threadId: "thr_sent_first",
    });

    const cleared = await clearAfter("all", async () => {
      await repository.createDispatch({
        agentDisplayName: "Review agent",
        agentId: "agt_comment_clear",
        createdAt: changedAt,
        id: "dsp_comment_clear",
        idempotencyKey: "dispatch-comment-clear",
        installationId,
        note: null,
        projectId: defaultProjectId,
        restrictedScope: {kind: "all"},
        sender: reviewer,
        threadIds: sentIds,
      });
    });

    expect(cleared).toEqual({deleted: 1, skippedDispatched: 2});
    expect(await remainingThreads()).toEqual(sentIds);
    expect(await repository.listReplies("thr_sent_first")).toHaveLength(1);
    // Only the comment that went has a delete action.
    expect(await deleteActionCount()).toBe(1);
  });

  it("keeps a resolved comment that was reopened after the clear listed it", async () => {
    await Promise.all(["thr_reopened", "thr_resolved"].map(openThread));
    await setThreadState("thr_reopened", commentThreadStates.resolved);
    await setThreadState("thr_resolved", commentThreadStates.resolved);

    const cleared = await clearAfter(
      "resolved",
      () => setThreadState("thr_reopened", commentThreadStates.open),
    );

    expect(cleared).toEqual({deleted: 1, skippedDispatched: 0});
    expect(await remainingThreads()).toEqual(["thr_reopened"]);
    expect(await deleteActionCount()).toBe(1);
  });
});

/** Clear the artifact's comments, with another write committed just before the clear's own batch. */
function clearAfter(
  scope: "all" | "resolved",
  commitFirst: () => Promise<void>,
) {
  const overlapped: D1Database = {
    batch: async <Row>(statements: Parameters<D1Database["batch"]>[0]) => {
      await commitFirst();
      return database.batch<Row>(statements);
    },
    dump: () => database.dump(),
    exec: (query) => database.exec(query),
    prepare: (query) => database.prepare(query),
    withSession: (constraintOrBookmark) =>
      database.withSession(constraintOrBookmark),
  };
  return createD1ArtifactRepository(overlapped, installationId).clearThreads({
    artifactId,
    authorizedByPrincipalId: null,
    clearedAt: changedAt,
    principalId: reviewer.principalId,
    projectId: defaultProjectId,
    scope,
    versionId: null,
  });
}

async function openThread(id: string): Promise<void> {
  await repository.createThread({
    anchor: null,
    artifactId,
    author: reviewer,
    body: "A comment.",
    createdAt,
    id,
    idempotencyKey: `thread-${id}`,
    installationId,
    path: null,
    projectId: defaultProjectId,
    versionId,
  });
}

async function setThreadState(
  threadId: string,
  state: "open" | "resolved",
): Promise<void> {
  const resolved = state === commentThreadStates.resolved;
  await repository.updateThread({
    anchor: null,
    artifactId,
    authorizedByPrincipalId: null,
    body: null,
    principalId: reviewer.principalId,
    projectId: defaultProjectId,
    state: {
      resolvedAt: resolved ? changedAt : null,
      resolvedBy: resolved ? reviewer : null,
      state,
    },
    threadId,
    updatedAt: changedAt,
  });
}

async function remainingThreads(): Promise<readonly string[]> {
  const rows = await database.prepare(
    "SELECT id FROM comment_threads ORDER BY id",
  ).all<{readonly id: string}>();
  return rows.results.map(({id}) => id);
}

async function deleteActionCount(): Promise<number | null> {
  return database.prepare(
    "SELECT COUNT(*) AS total FROM actions WHERE action = 'comment_delete'",
  ).first<number>("total");
}
