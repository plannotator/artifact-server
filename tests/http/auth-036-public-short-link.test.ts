import {randomUUID} from "node:crypto";
import {afterEach, beforeEach, describe, expect, test} from "vitest";

import {
  apiHeaders,
  createTestInstallation,
  fetchVersion,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";
import {publishNew, type PublishResponse} from "../support/publishing.js";

const publicBody = "AUTH036 public artifact body";
const privateBody = "AUTH036 private artifact body";

const missingAnswer = {error: {code: "ARTIFACT_NOT_FOUND"}};

describe("AUTH-036 public short link on the review path", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let published: PublishResponse;
  let privateArtifact: PublishResponse;

  const shortLink = (artifactId: string, suffix = "") =>
    new URL(`/review/${artifactId}${suffix}`, server.baseUrl);

  // Each non-public flavour must be indistinguishable from an unknown id.
  const expectMissing = async (url: URL) => {
    const response = await fetch(url, {redirect: "manual"});
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject(missingAnswer);
    return body;
  };

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    published = (await publishNew(server, installation, {
      accessSetting: "public_link",
      content: publicBody,
      idempotencyKey: "auth036-public-artifact-key",
      name: "AUTH036 public",
      projectId: "prj_default",
    })).body;
    privateArtifact = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: privateBody,
      idempotencyKey: "auth036-private-artifact-key",
      name: "AUTH036 private",
      projectId: "prj_default",
    })).body;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("legacy public link still redirects signed out and serves real content", async () => {
    const link = new URL(`/artifacts/${published.artifact.id}`, server.baseUrl);
    const redirect = await fetch(link, {redirect: "manual"});
    expect(redirect.status).toBe(302);
    const location = redirect.headers.get("location");
    expect(location).not.toBeNull();
    const target = new URL(location ?? "");
    expect(target.hostname.endsWith(".localhost")).toBe(true);

    const content = await fetchVersion(server, target.toString());
    expect(content.status).toBe(200);
    await expect(content.text()).resolves.toContain(publicBody);
  });

  test("legacy private link grants no content signed out", async () => {
    const link = new URL(`/artifacts/${privateArtifact.artifact.id}`, server.baseUrl);
    const response = await fetch(link, {redirect: "manual"});
    expect(response.status).toBe(401);
    await expect(response.text()).resolves.not.toContain(privateBody);
  });

  test("legacy unknown link stays a real 404 with the shared code", async () => {
    const response = await fetch(
      new URL(`/artifacts/art_${randomUUID()}`, server.baseUrl),
      {redirect: "manual"},
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject(missingAnswer);
  });

  test("AUTH-036-B review/<public id> redirects signed out with no-store", async () => {
    const response = await fetch(shortLink(published.artifact.id), {redirect: "manual"});
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const location = response.headers.get("location");
    expect(location).not.toBeNull();
    const target = new URL(location ?? "");
    expect(target.hostname.endsWith(".localhost")).toBe(true);
    const content = await fetchVersion(server, target.toString());
    await expect(content.text()).resolves.toContain(publicBody);
  });

  test("AUTH-036-F review/<missing, unpublished, private> share one identical answer", async () => {
    const unknownBody = await expectMissing(shortLink(`art_${randomUUID()}`));

    const privateBodyResponse = await expectMissing(shortLink(privateArtifact.artifact.id));
    expect(privateBodyResponse).toBe(unknownBody);
    expect(privateBodyResponse).not.toContain(privateBody);

    const api = await fetch(
      new URL(`/api/v1/artifacts/${privateArtifact.artifact.id}`, server.baseUrl),
      {redirect: "manual"},
    );
    expect(api.status).toBe(401);
    await expect(api.text()).resolves.not.toContain(privateBody);
  });

  test("unpublished after sharing answers exactly like an unknown id", async () => {
    const unknownBody = await expectMissing(shortLink(`art_${randomUUID()}`));
    // The only way back to non-public is PATCH …/access (see changeAccessSchema).
    const flip = await fetch(
      new URL(`/api/v1/artifacts/${published.artifact.id}/access`, server.baseUrl),
      {
        body: JSON.stringify({
          accessSetting: "account_required",
          expectedCurrentVersionId: published.version.id,
        }),
        headers: apiHeaders(installation, "auth036-unpublish-key"),
        method: "PATCH",
      },
    );
    expect(flip.status).toBe(200);
    const body = await expectMissing(shortLink(published.artifact.id));
    expect(body).toBe(unknownBody);
  });

  test("trailing slash, double slash and nested paths never serve the shell", async () => {
    const unknownBody = await expectMissing(shortLink(`art_${randomUUID()}`));
    const hostile = [published.artifact.id, `art_${randomUUID()}`].flatMap(
      (artifactId) => ["/", "//", "/extra", "/extra/deeper"].map((suffix) =>
        shortLink(artifactId, suffix)
      ),
    );
    const answers = await Promise.all(hostile.map((url) => expectMissing(url)));
    expect(answers).toEqual(hostile.map(() => unknownBody));
  });

  test("malformed ids are a 404, not a 200 shell", async () => {
    const unknownBody = await expectMissing(shortLink(`art_${randomUUID()}`));
    const paths = [
      `/review/art_notauuid`,
      `/review/art_`,
      `/review/art_zzz/`,
      // Encoded dots survive URL normalisation, so this reaches the resolver.
      `/review/art_${randomUUID()}%2e%2e%2fx`,
    ];
    const answers = await Promise.all(
      paths.map((path) => expectMissing(new URL(path, server.baseUrl))),
    );
    expect(answers).toEqual(paths.map(() => unknownBody));
  });

  test("review SPA routes and unauthenticated API stay unchanged", async () => {
    const routes = ["/review", "/review/", "/review/settings", "/review/settings/projects"];
    const shells = await Promise.all(
      routes.map((route) =>
        fetch(new URL(route, server.baseUrl), {redirect: "manual"})
      ),
    );
    expect(shells.map((response) => response.status)).toEqual(routes.map(() => 200));
    const api = await fetch(
      new URL(`/api/v1/artifacts/art_${randomUUID()}`, server.baseUrl),
      {redirect: "manual"},
    );
    expect(api.status).toBe(401);
  });
});
