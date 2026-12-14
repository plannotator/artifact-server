import {expect} from "@playwright/test";

import {
  commitStagedUpload, createStagedUpload, uploadEveryStagedFile,
  type PublishResponse, type TestSiteFile,
} from "../support/publishing.js";
import type {BrowserFixture} from "./browser-fixture.js";

/** Exercise the same staged files and commit boundary used by a publisher. */
export async function publishFiles(
  fixture: BrowserFixture,
  files: readonly TestSiteFile[],
  options: {
    readonly access?: "public_link" | "account_required";
    readonly entry?: string;
    readonly name?: string;
    readonly mode?: "annotate" | "interact";
    readonly previous?: PublishResponse;
  } = {},
): Promise<PublishResponse> {
  const {installation, server} = fixture;
  const {body} = await createStagedUpload(server, installation, options.entry ?? "index.html", files);
  const uploaded = await uploadEveryStagedFile(installation, body, files);
  expect(uploaded.every((response) => response.ok)).toBe(true);
  const result = await commitStagedUpload(installation, body, crypto.randomUUID(),
    options.previous === undefined ? {
      accessSetting: options.access ?? "account_required",
      kind: "new_artifact",
      name: options.name ?? "Field guide",
      reviewMode: options.mode ?? "annotate",
    } : {
      artifactId: options.previous.artifact.id,
      expectedCurrentVersionId: options.previous.version.id,
      kind: "new_version",
    });
  return result.body;
}

export function htmlFile(path: string, title: string): TestSiteFile {
  return {
    bytes: new TextEncoder().encode(`<!doctype html><html lang="en"><title>${title}</title><h1>${title}</h1></html>`),
    mediaType: "text/html; charset=utf-8",
    path,
  };
}
