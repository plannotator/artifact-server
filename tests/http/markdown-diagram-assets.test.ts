import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

import {afterEach, beforeEach, describe, expect, test} from "vitest";

import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const rendererModule = "export const renderer = true;\n";
const applicationModule = "export const application = true;\n";

describe("Markdown diagram renderer assets", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let webAssetsRoot: string;

  beforeEach(async () => {
    installation = await createTestInstallation();
    webAssetsRoot = await mkdtemp(path.join(tmpdir(), "artifact-server-diagram-assets-"));
    await mkdir(path.join(webAssetsRoot, "assets", "markdown-diagram"), {recursive: true});
    await writeFile(path.join(webAssetsRoot, "assets", "markdown-diagram", "entry-abc123.js"), rendererModule);
    await writeFile(path.join(webAssetsRoot, "assets", "review-abc123.js"), applicationModule);
    server = await startTestServer(installation, {webAssetsRoot});
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
    await rm(webAssetsRoot, {force: true, recursive: true});
  });

  test("only the isolated diagram renderer is readable by an opaque-origin frame", async () => {
    // The diagram frame has an opaque origin, so its module requests carry
    // `Origin: null` and need a wildcard CORS grant. Nothing else gets one.
    const renderer = await fetch(`${server.baseUrl}/assets/markdown-diagram/entry-abc123.js`, {
      headers: {Origin: "null"},
    });
    expect(renderer.status).toBe(200);
    expect(renderer.headers.get("access-control-allow-origin")).toBe("*");
    expect(renderer.headers.get("access-control-allow-credentials")).toBeNull();
    expect(renderer.headers.get("content-type")).toContain("javascript");
    expect(renderer.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await renderer.text()).toBe(rendererModule);

    const revalidated = await fetch(`${server.baseUrl}/assets/markdown-diagram/entry-abc123.js`, {
      headers: {"If-None-Match": renderer.headers.get("etag") ?? "", Origin: "null"},
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("access-control-allow-origin")).toBe("*");

    const application = await fetch(`${server.baseUrl}/assets/review-abc123.js`, {
      headers: {Origin: "null"},
    });
    expect(application.status).toBe(200);
    expect(application.headers.get("access-control-allow-origin")).toBeNull();

    const shell = await fetch(`${server.baseUrl}/review`, {headers: {Origin: "null"}});
    expect(shell.headers.get("access-control-allow-origin")).toBeNull();
  });
});
