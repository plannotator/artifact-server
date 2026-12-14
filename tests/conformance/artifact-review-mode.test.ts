import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  apiHeaders,
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";
import {publishNew, publishVersion} from "../support/publishing.js";
import {issueApiKey, signInAdministrator} from "../support/agent-dispatch.js";

const artifactDetailsSchema = z.object({
  artifact: z.object({currentVersionId: z.string(), reviewMode: z.enum(["annotate", "interact"])}).loose(),
  current: z.object({manifest: z.unknown(), version: z.unknown()}).loose(),
}).loose();
const actionListSchema = z.object({actions: z.array(z.object({action: z.string()}).loose())});
const stateSchema = z.object({
  artifact: z.object({id: z.string(), reviewMode: z.enum(["annotate", "interact"])}),
  replayed: z.boolean(),
  version: z.object({id: z.string()}),
});

describe("artifact review mode", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
  });
  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("ART-012-B: publishing and updating the review default preserves saved version identity", async () => {
    const legacy = await publishNew(server, installation, {
      accessSetting: "account_required", content: "legacy", idempotencyKey: "artifact_review_mode_default",
    });
    expect(legacy.body.artifact.reviewMode).toBe("annotate");
    const published = await publishNew(server, installation, {
      accessSetting: "account_required", content: "<button>Interact</button>",
      idempotencyKey: "artifact_review_mode_interact", reviewMode: "interact",
    });
    expect(published.body.artifact.reviewMode).toBe("interact");
    const url = `${server.baseUrl}/api/v1/artifacts/${published.body.artifact.id}/review-mode`;
    const input = {expectedCurrentVersionId: published.body.version.id, reviewMode: "annotate"};
    const change = () => fetch(url, {
      body: JSON.stringify(input), headers: apiHeaders(installation, "artifact_review_mode_update"), method: "PATCH",
    });
    const response = await change();
    expect(response.status).toBe(200);
    expect(stateSchema.parse(await response.json())).toMatchObject({
      artifact: {reviewMode: "annotate"}, replayed: false, version: {id: published.body.version.id},
    });
    expect(stateSchema.parse(await (await change()).json()).replayed).toBe(true);
    const version = await publishVersion(server, installation, {
      artifactId: published.body.artifact.id, content: "<button>Updated</button>",
      expectedCurrentVersionId: published.body.version.id, idempotencyKey: "artifact_review_mode_version",
    });
    expect(version.body.artifact.reviewMode).toBe("annotate");
    await server.stop();
    server = await startTestServer(installation);
    const details = await fetch(`${server.baseUrl}/api/v1/artifacts/${published.body.artifact.id}`, {
      headers: apiHeaders(installation, "artifact_review_read_001"),
    });
    expect(await details.json()).toMatchObject({artifact: {reviewMode: "annotate"}});
  });

  test("ART-012-F: invalid, stale, unauthorized, and conflicting mode mutations leave the artifact unchanged", async () => {
    const published = await publishNew(server, installation, {
      accessSetting: "account_required", content: "mode rejection", idempotencyKey: "artifact_review_mode_reject",
    });
    const artifactUrl = `${server.baseUrl}/api/v1/artifacts/${published.body.artifact.id}`;
    const url = `${artifactUrl}/review-mode`;
    const change = (headers: Headers | Record<string, string>, reviewMode: string, versionId = published.body.version.id) =>
      fetch(url, {
        body: JSON.stringify({expectedCurrentVersionId: versionId, reviewMode}),
        headers, method: "PATCH",
      });
    const accepted = await change(apiHeaders(installation, "artifact_review_mode_accepted"), "interact");
    expect(accepted.status).toBe(200);
    const readState = async (key: string) => {
      const details = artifactDetailsSchema.parse(await (await fetch(artifactUrl, {
        headers: apiHeaders(installation, key),
      })).json());
      const actions = actionListSchema.parse(await (await fetch(`${artifactUrl}/actions`, {
        headers: apiHeaders(installation, `${key}_actions`),
      })).json());
      return {actions: actions.actions.map(({action}) => action).toSorted(), details};
    };
    const before = await readState("artifact_review_read_before");
    expect(before.details.artifact.reviewMode).toBe("interact");
    expect(before.actions).toEqual(["change_review_mode", "publish"]);

    expect((await change(apiHeaders(installation, "artifact_review_invalid_mode"), "INTERACT")).status).toBe(422);
    expect((await change(apiHeaders(installation, "artifact_review_stale_mode"), "annotate", "ver_stale")).status)
      .toBe(409);
    expect((await change(apiHeaders(installation, "artifact_review_mode_accepted"), "annotate")).status).toBe(409);
    expect((await change({"Content-Type": "application/json"}, "annotate")).status).toBe(401);
    const administrator = await signInAdministrator(server, installation);
    const token = await issueApiKey(server, administrator, ["artifact:publish:any"], "Publisher only");
    expect((await change({
      Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": "review_mode_scoped_denied",
    }, "annotate")).status).toBe(403);

    expect(await readState("artifact_review_read_after")).toEqual(before);
  });

  test("a conflicting publication retry cannot change the original review default", async () => {
    const input = {accessSetting: "account_required" as const, content: "same bytes", idempotencyKey: "artifact_review_mode_retry"};
    const first = await publishNew(server, installation, input);
    const explicit = await publishNew(server, installation, {...input, reviewMode: "annotate"});
    expect(explicit.body.replayed).toBe(true);
    expect(explicit.body.artifact.id).toBe(first.body.artifact.id);
    await expect(publishNew(server, installation, {...input, reviewMode: "interact"}))
      .rejects.toThrow("HTTP 409");
  });
});
