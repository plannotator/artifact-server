import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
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

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const iconFixture =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';

describe("application icon", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let webAssetsRoot: string;

  beforeEach(async () => {
    installation = await createTestInstallation();
    webAssetsRoot = await mkdtemp(
      path.join(tmpdir(), "artifact-server-favicon-"),
    );
    await writeFile(path.join(webAssetsRoot, "favicon.svg"), iconFixture);
    server = await startTestServer(installation, {webAssetsRoot});
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
    await rm(webAssetsRoot, {force: true, recursive: true});
  });

  test("both HTML shells link an icon the web build ships", async () => {
    const shells = await Promise.all(
      ["review.html", "review-frame.html"].map((shell) =>
        readFile(path.join(repositoryRoot, "apps/web", shell), "utf8")
      ),
    );
    for (const document of shells) {
      expect(document).toContain('<link rel="icon" href="/favicon.svg"');
    }
    const shipped = await readFile(
      path.join(repositoryRoot, "apps/web/public/favicon.svg"),
      "utf8",
    );
    expect(shipped).toContain("<svg");
  });

  test("the server serves the icon with the restrictive application headers", async () => {
    const response = await fetch(`${server.baseUrl}/favicon.svg`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    // An SVG document must never run script, even when opened directly.
    expect(response.headers.get("content-security-policy"))
      .toContain("script-src 'self'");
    expect(response.headers.get("content-security-policy"))
      .toContain("default-src 'self'");
    expect(response.headers.get("cache-control"))
      .toBe("no-cache, must-revalidate");
    expect(await response.text()).toBe(iconFixture);

    const etag = response.headers.get("etag");
    expect(etag).not.toBeNull();
    const revalidated = await fetch(`${server.baseUrl}/favicon.svg`, {
      headers: {"If-None-Match": etag ?? ""},
    });
    expect(revalidated.status).toBe(304);

    const head = await fetch(`${server.baseUrl}/favicon.svg`, {method: "HEAD"});
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  test("only the icon path is served from the web root", async () => {
    await writeFile(path.join(webAssetsRoot, "other.svg"), iconFixture);
    expect((await fetch(`${server.baseUrl}/other.svg`)).status).toBe(404);
    expect((await fetch(`${server.baseUrl}/favicon.svg/extra`)).status)
      .toBe(404);
  });
});
