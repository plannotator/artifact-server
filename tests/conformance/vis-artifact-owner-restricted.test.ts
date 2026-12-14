import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {publishVersion} from "../support/publishing.js";
import {
  type Actor,
  errorSchema,
  type KeyActor,
  observe,
  type ObservedAnswer,
  RestrictedAccessClient,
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

const threadSchema = z.object({thread: z.object({id: z.string()}).loose()}).loose();
const agentSchema = z.object({agent: z.object({id: z.string()}).loose()}).loose();
const mcpListSchema = z.object({
  artifacts: z.array(z.object({name: z.string()}).loose()),
}).loose();

describe("artifact owners and restricted access", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let client: RestrictedAccessClient;
  let ada: KeyActor;
  let ben: KeyActor;
  let service: KeyActor;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    ada = await client.member("Ada", "ada@example.test");
    ben = await client.member("Ben", "ben@example.test");
    service = await client.issueKey(null, "Release bot");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("VIS-001-B: each creator is recorded as owner and an upgrade backfills owners from version 1", async () => {
    expect.hasAssertions();
    const byAda = (await client.publish(ada, installation, "Ada's page", "account_required")).artifact;
    const byService = (await client.publish(service, installation, "Bot page", "account_required")).artifact;
    expect((await client.read(ada, byAda.id)).ownerPrincipalId).toBe(ada.id);
    expect((await client.read(service, byService.id)).ownerPrincipalId)
      .toBe(service.id);

    // A database from before owners were recorded has no owner column at all.
    await server.stop();
    const database = openDatabase();
    database.exec(`
      DROP INDEX artifacts_project_owner_active_created;
      ALTER TABLE artifacts DROP COLUMN owner_principal_id;
      PRAGMA user_version = 14;
    `);
    database.close();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    expect((await client.read(ada, byAda.id)).ownerPrincipalId).toBe(ada.id);
    expect((await client.read(service, byService.id)).ownerPrincipalId)
      .toBe(service.id);
  });

  test("VIS-001-F: republishing, restoring, and changing tags or access through another member never change the owner", async () => {
    expect.hasAssertions();
    const published = (await client.publish(ada, installation, "Ada's shared page", "account_required")).artifact;
    const firstVersionId = published.currentVersionId;
    const second = await publishVersion(server, as(ben), {
      artifactId: published.id,
      content: "Ben's edit",
      expectedCurrentVersionId: firstVersionId,
      idempotencyKey: "vis-001-ben-version",
      projectId: published.projectId,
    });
    expect(second.response.status).toBe(201);
    const restored = await client.api(ben, "POST", `/api/v1/artifacts/${published.id}/restore`, {
      expectedCurrentVersionId: second.body.version.id,
      versionId: firstVersionId,
    });
    expect(restored.status).toBe(200);
    const afterRestore = await client.read(ben, published.id);
    expect((await client.api(ben, "PATCH", `/api/v1/artifacts/${published.id}/tags`, {
      expectedCurrentVersionId: afterRestore.currentVersionId,
      tags: ["edited-by-ben"],
    })).status).toBe(200);
    expect((await client.api(ben, "PATCH", `/api/v1/artifacts/${published.id}/access`, {
      accessSetting: "public_link",
      expectedCurrentVersionId: afterRestore.currentVersionId,
    })).status).toBe(200);

    expect((await client.read(ada, published.id)).ownerPrincipalId).toBe(ada.id);

    // Restarting runs the owner migration again; it never overwrites an owner.
    await server.stop();
    server = await startTestServer(installation);
    client = await RestrictedAccessClient.start(server, installation);
    expect((await client.read(ada, published.id)).ownerPrincipalId).toBe(ada.id);
  });

  test("VIS-002-B: the owner and an administrator use a restricted artifact on every surface, and only an explicit choice shares it", async () => {
    expect.hasAssertions();
    const {artifact: draft} = await client.publish(ada, installation, "Ada's draft", "restricted");
    expect(draft.accessSetting).toBe("restricted");
    const next = await publishVersion(server, as(ada), {
      artifactId: draft.id,
      content: "Ada's second draft",
      expectedCurrentVersionId: draft.currentVersionId,
      idempotencyKey: "vis-002-ada-version",
      projectId: draft.projectId,
    });
    expect(next.response.status).toBe(201);
    const secondVersionId = next.body.version.id;
    const thread = await commentOn(ada, draft.id, secondVersionId);

    const viewers: readonly Actor[] = [ada, client.administrator];
    const readPaths = everyReadPath(
      draft.id,
      draft.currentVersionId,
      secondVersionId,
      thread,
    );
    const answers = await Promise.all(viewers.flatMap((viewer) =>
      readPaths.map(async ([method, readPath]) => ({
        readPath,
        status: (await client.api(viewer, method, readPath)).status,
      }))
    ));
    // Every route finds the artifact; /media still refuses an HTML file.
    expect(answers.filter(({status}) => status === 404 || status >= 500)).toEqual([]);
    const listings = await Promise.all(viewers.flatMap((viewer) =>
      ["", "?search=draft", "?sort=comments&comments=with"].map((query) =>
        client.listedNames(viewer, query)
      )
    ));
    for (const names of listings) expect(names).toContain("Ada's draft");
    const owned = await client.mcp(ada, "artifact_get", {artifactId: draft.id});
    expect(owned.isError).toBe(false);
    const mcpList = await client.mcp(ada, "artifact_list", {});
    expect(mcpListSchema.parse(mcpList.structured).artifacts
      .map(({name}) => name)).toContain("Ada's draft");
    const agent = await registerAgent(service);
    expect((await dispatch(ada, agent, [thread])).status).toBe(201);

    // Sharing is the owner's explicit choice: account_required shows it to
    // members, and public_link to anyone with the link.
    expect(await client.listedNames(ben)).not.toContain("Ada's draft");
    expect((await client.api(ada, "PATCH", `/api/v1/artifacts/${draft.id}/access`, {
      accessSetting: "account_required",
      expectedCurrentVersionId: secondVersionId,
    })).status).toBe(200);
    expect(await client.listedNames(ben)).toContain("Ada's draft");
    expect((await client.api(ada, "PATCH", `/api/v1/artifacts/${draft.id}/access`, {
      accessSetting: "public_link",
      expectedCurrentVersionId: secondVersionId,
    })).status).toBe(200);
    const publicLink = await fetch(new URL(`/artifacts/${draft.id}`, server.baseUrl), {
      redirect: "manual",
    });
    expect(publicLink.status).toBe(302);

    // An administrator can restrict, and lift the restriction, on anyone's artifact.
    expect((await client.api(client.administrator, "PATCH", `/api/v1/artifacts/${draft.id}/access`, {
      accessSetting: "restricted",
      expectedCurrentVersionId: secondVersionId,
    })).status).toBe(200);
    expect(await client.listedNames(ben)).not.toContain("Ada's draft");
    expect((await client.read(client.administrator, draft.id)).accessSetting)
      .toBe("restricted");
  });

  test("VIS-002-F: other members and service principals find a restricted artifact on no read path, and every answer matches an unknown artifact", async () => {
    expect.hasAssertions();
    const shared = await client.publish(ada, installation, "Ada's page", "account_required");
    const artifact = shared.artifact;
    const next = await publishVersion(server, as(ada), {
      artifactId: artifact.id,
      content: "Ada's second page",
      expectedCurrentVersionId: artifact.currentVersionId,
      idempotencyKey: "vis-002-f-ada-version",
      projectId: artifact.projectId,
    });
    expect(next.response.status).toBe(201);
    const secondVersionId = next.body.version.id;
    const thread = await commentOn(ada, artifact.id, secondVersionId);
    expect((await client.api(ada, "PATCH", `/api/v1/artifacts/${artifact.id}/tags`, {
      expectedCurrentVersionId: secondVersionId,
      tags: ["quarterly-plan"],
    })).status).toBe(200);
    // Ben publishes a version while it is shared; his replay must not reveal it later.
    const replayKey = "vis-002-f-ben-replay";
    const bens = await publishVersion(server, as(ben), {
      artifactId: artifact.id,
      content: "Ben's version",
      expectedCurrentVersionId: secondVersionId,
      idempotencyKey: replayKey,
      projectId: artifact.projectId,
    });
    expect(bens.response.status).toBe(201);
    const currentVersionId = bens.body.version.id;

    // Only the owner or an administrator may restrict, even with manage:any.
    const denied = await client.api(ben, "PATCH", `/api/v1/artifacts/${artifact.id}/access`, {
      accessSetting: "restricted",
      expectedCurrentVersionId: currentVersionId,
    });
    expect(denied.status).toBe(403);
    expect(errorSchema.parse(await denied.json()).error.code).toBe("AUTHORIZATION_DENIED");
    expect((await client.api(ada, "PATCH", `/api/v1/artifacts/${artifact.id}/access`, {
      accessSetting: "restricted",
      expectedCurrentVersionId: currentVersionId,
    })).status).toBe(200);

    const hiddenPaths = everyReadPath(artifact.id, artifact.currentVersionId, secondVersionId, thread);
    const unknownPaths = everyReadPath(unknownArtifactId, artifact.currentVersionId, secondVersionId, thread);
    const mutations = [
      ["PATCH", "/access", {accessSetting: "account_required", expectedCurrentVersionId: currentVersionId}],
      ["PATCH", "/tags", {expectedCurrentVersionId: currentVersionId, tags: ["outsider"]}],
      ["PATCH", "/review-mode", {expectedCurrentVersionId: currentVersionId, reviewMode: "interact"}],
      ["POST", "/restore", {expectedCurrentVersionId: currentVersionId, versionId: secondVersionId}],
      ["PUT", "/owner", {expectedCurrentVersionId: currentVersionId, ownerPrincipalId: ben.id}],
      ["DELETE", "", {expectedCurrentVersionId: currentVersionId}],
    ] as const;
    const outsiders = [ben, service] as const;

    const listings = await Promise.all(outsiders.flatMap((outsider) =>
      ["", "?search=page", "?tags=quarterly-plan", "?sort=comments&comments=with"]
        .map((query) => client.listedNames(outsider, query))
    ));
    for (const names of listings) expect(names).not.toContain("Ada's page");

    // Indistinguishable from an artifact that does not exist, path by path.
    const reads = await Promise.all(outsiders.flatMap((outsider) =>
      hiddenPaths.map(async ([method, readPath], index) => {
        const unknownPath = unknownPaths[index]?.[1] ?? "";
        return {
          hidden: withoutId(artifact.id, await observe(await client.api(outsider, method, readPath))),
          readPath,
          unknown: withoutId(unknownArtifactId, await observe(await client.api(outsider, method, unknownPath))),
        };
      })
    ));
    expect(reads.map(({hidden, readPath}) => [readPath, hidden]))
      .toEqual(reads.map(({readPath, unknown}) => [readPath, unknown]));
    expect(reads.filter(({hidden}) => hidden.status !== 404)).toEqual([]);
    const writes = await Promise.all(outsiders.flatMap((outsider) =>
      mutations.map(async ([method, suffix, body]) => ({
        hidden: withoutId(artifact.id, await observe(await client.api(
          outsider,
          method,
          `/api/v1/artifacts/${artifact.id}${suffix}`,
          body,
        ))),
        suffix,
        unknown: withoutId(unknownArtifactId, await observe(await client.api(
          outsider,
          method,
          `/api/v1/artifacts/${unknownArtifactId}${suffix}`,
          body,
        ))),
      }))
    ));
    expect(writes.map(({hidden, suffix}) => [suffix, hidden]))
      .toEqual(writes.map(({suffix, unknown}) => [suffix, unknown]));

    // MCP tools answer exactly as they do for an unknown artifact.
    const tools = await Promise.all(outsiders.flatMap((outsider) =>
      mcpReads(secondVersionId, thread).map(async ([tool, toolArguments]) => ({
        hidden: await client.mcp(outsider, tool, {...toolArguments, artifactId: artifact.id}),
        tool,
        unknown: await client.mcp(outsider, tool, {...toolArguments, artifactId: unknownArtifactId}),
      }))
    ));
    expect(tools.filter(({hidden}) => !hidden.isError)).toEqual([]);
    expect(tools.map(({hidden, tool}) => [tool, hidden.structured]))
      .toEqual(tools.map(({tool, unknown}) => [tool, unknown.structured]));
    const mcpListings = await Promise.all(outsiders.flatMap((outsider) => [
      client.mcp(outsider, "artifact_list", {}),
      client.mcp(outsider, "artifact_list", {tag: "quarterly-plan"}),
    ]));
    for (const listed of mcpListings) {
      expect(mcpListSchema.parse(listed.structured).artifacts
        .map(({name}) => name)).not.toContain("Ada's page");
    }

    // A replayed idempotency key does not return the now hidden artifact.
    await expect(publishVersion(server, as(ben), {
      artifactId: artifact.id,
      content: "Ben's version",
      expectedCurrentVersionId: secondVersionId,
      idempotencyKey: replayKey,
      projectId: artifact.projectId,
    })).rejects.toThrow("HTTP 404");

    // Dispatching the artifact's thread answers like an unknown thread.
    const agent = await registerAgent(service);
    const [hiddenDispatch, unknownDispatch] = await Promise.all([
      dispatch(ben, agent, [thread]),
      dispatch(ben, agent, ["thr_00000000-0000-4000-8000-000000000000"]),
    ]);
    expect(hiddenDispatch.status).toBe(unknownDispatch.status);
    expect(errorSchema.parse(await hiddenDispatch.json()).error.code)
      .toBe(errorSchema.parse(await unknownDispatch.json()).error.code);

    // Anonymous readers see it exactly like any artifact that needs sign-in.
    const accountRequired = await client.publish(ada, installation, "Signed-in page", "account_required");
    const [restrictedLink, privateLink] = await Promise.all([
      observe(await client.api(null, "GET", `/artifacts/${artifact.id}`)),
      observe(await client.api(null, "GET", `/artifacts/${accountRequired.artifact.id}`)),
    ]);
    expect(restrictedLink).toEqual(privateLink);
    const [restrictedShortLink, unknownShortLink] = await Promise.all([
      observe(await client.api(null, "GET", `/review/${artifact.id}`)),
      observe(await client.api(null, "GET", `/review/${unknownArtifactId}`)),
    ]);
    expect(restrictedShortLink).toEqual(unknownShortLink);
    expect((await fetchVersion(server, shared.versionUrl)).status).toBe(401);

    // A service principal could never see what it created, so it cannot start one restricted.
    await expect(client.publish(service, installation, "Bot draft", "restricted"))
      .rejects.toThrow("HTTP 403");

    expect((await client.read(ada, artifact.id)).accessSetting).toBe("restricted");
  });

  function as(actor: KeyActor): TestInstallation {
    return {...installation, apiToken: actor.token};
  }

  async function commentOn(
    actor: KeyActor,
    artifactId: string,
    versionId: string,
  ): Promise<string> {
    const response = await client.api(
      actor,
      "POST",
      `/api/v1/artifacts/${artifactId}/versions/${versionId}/comments`,
      {body: "Please check this."},
    );
    expect(response.status).toBe(201);
    return threadSchema.parse(await response.json()).thread.id;
  }

  async function registerAgent(actor: KeyActor): Promise<string> {
    const response = await client.api(actor, "POST", "/api/v1/agents", {
      displayName: "Test agent",
      kind: "pi",
      workingDirectory: "/tmp/agent",
    });
    expect(response.status).toBeLessThan(300);
    return agentSchema.parse(await response.json()).agent.id;
  }

  function dispatch(
    actor: KeyActor,
    agentId: string,
    threadIds: readonly string[],
  ): Promise<Response> {
    return client.api(actor, "POST", "/api/v1/agent-dispatches", {agentId, threadIds});
  }

  function openDatabase(): DatabaseSync {
    return new DatabaseSync(
      path.join(installation.dataDirectory, "artifact-server.db"),
    );
  }
});

/** Every artifact read route, as [method, path] pairs. */
function everyReadPath(
  artifactId: string,
  firstVersionId: string,
  secondVersionId: string,
  threadId: string,
): readonly (readonly [string, string])[] {
  const base = `/api/v1/artifacts/${artifactId}`;
  const version = `${base}/versions/${secondVersionId}`;
  return [
    ["GET", base],
    ["GET", `${base}/versions`],
    ["GET", version],
    ["GET", `${version}/file?path=index.html`],
    ["GET", `${version}/media?path=index.html`],
    ["GET", `${version}/archive`],
    ["GET", `${base}/comparisons?fromVersionId=${firstVersionId}&toVersionId=${secondVersionId}`],
    ["GET", `${base}/actions`],
    ["GET", `${base}/comments`],
    ["GET", `${base}/comments/${threadId}`],
    ["POST", `${base}/content-sessions`],
    ["POST", `${version}/content-sessions`],
    ["POST", `${version}/preview-leases`],
  ];
}

/** Every MCP read tool, with arguments other than the artifact id. */
function mcpReads(
  versionId: string,
  threadId: string,
): readonly (readonly [string, Readonly<Record<string, string>>])[] {
  return [
    ["artifact_get", {}],
    ["artifact_open", {versionId}],
    ["artifact_version_list", {}],
    ["artifact_diff", {fromVersionId: versionId, toVersionId: versionId}],
    ["comment_list", {}],
    ["comment_get", {threadId}],
  ];
}

function withoutId(artifactId: string, answer: ObservedAnswer): ObservedAnswer {
  return {
    body: answer.body.replaceAll(artifactId, "<artifact>"),
    status: answer.status,
  };
}
