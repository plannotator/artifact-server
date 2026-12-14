import { z } from "zod";
import { createHash } from "node:crypto";

import type {
  RunningTestServer,
  TestInstallation,
} from "./runtime-harness.js";
import { apiHeaders } from "./runtime-harness.js";

const publishResponseSchema = z.object({
  artifact: z.object({
    accessSetting: z.enum(["account_required", "public_link", "restricted"]),
    createdAt: z.string(),
    currentVersionId: z.string(),
    deletedAt: z.string().nullable(),
    id: z.string(),
    name: z.string(),
    ownerPrincipalId: z.string().nullable(),
    projectId: z.string(),
    reviewMode: z.enum(["annotate", "interact"]),
    tags: z.array(z.string()),
  }),
  links: z.object({artifact: z.url(), review: z.url(), version: z.url()}),
  replayed: z.boolean(),
  version: z.object({
    artifactId: z.string(),
    contentToken: z.string(),
    createdAt: z.string(),
    entryPath: z.string(),
    id: z.string(),
    manifestDigest: z.string(),
    number: z.number().int().positive(),
    publisherPrincipalId: z.string(),
    projectId: z.string(),
    routingMode: z.enum(["static", "spa"]),
  }),
});

export type PublishResponse = z.infer<typeof publishResponseSchema>;

const createUploadResponseSchema = z.object({
  commitUrl: z.url(),
  expiresAt: z.string(),
  files: z.array(z.object({
    method: z.literal("PUT"),
    path: z.string(),
    size: z.number().int().nonnegative(),
    uploadUrl: z.url(),
  })),
  manifestDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  projectId: z.string(),
  uploadId: z.string(),
});

export type CreateUploadResponse = z.infer<typeof createUploadResponseSchema>;

export interface TestSiteFile {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly path: string;
}

export function parsePublishResponse(value: z.input<typeof publishResponseSchema>): PublishResponse {
  return publishResponseSchema.parse(value);
}

export interface PublishNewInput {
  readonly accessSetting: "account_required" | "public_link" | "restricted";
  readonly content: string;
  readonly idempotencyKey: string;
  readonly mediaType?: string;
  readonly name?: string;
  readonly path?: string;
  readonly projectId?: string;
  readonly reviewMode?: "annotate" | "interact";
  readonly tags?: readonly string[];
}

export interface PublishVersionInput {
  readonly artifactId: string;
  readonly content: string;
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  readonly mediaType?: string;
  readonly path?: string;
  readonly projectId?: string;
}

export async function publishNew(
  server: RunningTestServer,
  installation: TestInstallation,
  input: PublishNewInput,
): Promise<{readonly body: PublishResponse; readonly response: Response}> {
  const file = testFile(input.content, input.mediaType, input.path);
  const upload = await createStagedUpload(
    server,
    installation,
    file.path,
    [file],
    input.projectId,
  );
  await requireSuccessfulUploads(
    uploadEveryStagedFile(installation, upload.body, [file]),
  );
  const target = {
    accessSetting: input.accessSetting,
    kind: "new_artifact" as const,
    name: input.name ?? "Test artifact",
    tags: [...(input.tags ?? [])],
  };
  return commitStagedUpload(
    installation,
    upload.body,
    input.idempotencyKey,
    input.reviewMode === undefined ? target : {...target, reviewMode: input.reviewMode},
  );
}

export async function publishVersion(
  server: RunningTestServer,
  installation: TestInstallation,
  input: PublishVersionInput,
): Promise<{readonly body: PublishResponse; readonly response: Response}> {
  const file = testFile(input.content, input.mediaType, input.path);
  const upload = await createStagedUpload(
    server,
    installation,
    file.path,
    [file],
    input.projectId,
  );
  await requireSuccessfulUploads(
    uploadEveryStagedFile(installation, upload.body, [file]),
  );
  return commitStagedUpload(
    installation,
    upload.body,
    input.idempotencyKey,
    {
      artifactId: input.artifactId,
      expectedCurrentVersionId: input.expectedCurrentVersionId,
      kind: "new_version",
    },
  );
}

export async function createStagedUpload(
  server: RunningTestServer,
  installation: TestInstallation,
  entryPath: string,
  files: readonly TestSiteFile[],
  projectId?: string,
  routingMode: "spa" | "static" = "static",
): Promise<{readonly body: CreateUploadResponse; readonly response: Response}> {
  const declaredFiles = files.map((file) => ({
    mediaType: file.mediaType,
    path: file.path,
    sha256: createHash("sha256").update(file.bytes).digest("hex"),
    size: file.bytes.byteLength,
  }));
  const requestBody = projectId === undefined
    ? {entryPath, files: declaredFiles, routingMode}
    : {entryPath, files: declaredFiles, projectId, routingMode};
  const response = await fetch(`${server.baseUrl}/api/v1/uploads`, {
    body: JSON.stringify(requestBody),
    headers: {
      Authorization: `Bearer ${installation.apiToken}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  });
  const body = createUploadResponseSchema.parse(await response.json());
  return {body, response};
}

export async function uploadStagedFile(
  installation: TestInstallation,
  file: CreateUploadResponse["files"][number],
  bytes: Uint8Array,
): Promise<Response> {
  return fetch(file.uploadUrl, {
    body: copiedArrayBuffer(bytes),
    headers: {Authorization: `Bearer ${installation.apiToken}`},
    method: "PUT",
  });
}

function copiedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function uploadEveryStagedFile(
  installation: TestInstallation,
  upload: CreateUploadResponse,
  files: readonly TestSiteFile[],
): Promise<readonly Response[]> {
  return Promise.all(upload.files.map((planned) => {
    const file = files.find((candidate) => candidate.path === planned.path);
    if (file === undefined) {
      throw new Error(`The test fixture does not contain ${planned.path}.`);
    }
    return uploadStagedFile(installation, planned, file.bytes);
  }));
}

export async function commitStagedUpload(
  installation: TestInstallation,
  upload: CreateUploadResponse,
  idempotencyKey: string,
  target: z.input<typeof commitTargetSchema>,
): Promise<{readonly body: PublishResponse; readonly response: Response}> {
  const response = await fetch(upload.commitUrl, {
    body: JSON.stringify({target}),
    headers: apiHeaders(installation, idempotencyKey),
    method: "POST",
  });
  const responseBody: unknown = await response.json();
  const parsed = publishResponseSchema.safeParse(responseBody);
  if (!parsed.success) {
    throw new Error(
      `Staged upload commit returned HTTP ${response.status}: ${JSON.stringify(responseBody)}`,
    );
  }
  const body = parsed.data;
  return {body, response};
}

const commitTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    accessSetting: z.enum(["account_required", "public_link", "restricted"]),
    kind: z.literal("new_artifact"),
    name: z.string(),
    reviewMode: z.enum(["annotate", "interact"]).optional(),
    tags: z.array(z.string()).optional(),
  }),
  z.object({
    artifactId: z.string(),
    expectedCurrentVersionId: z.string(),
    kind: z.literal("new_version"),
  }),
]);

function testFile(
  content: string,
  mediaType: string | undefined,
  filePath: string | undefined,
): TestSiteFile {
  return {
    bytes: new TextEncoder().encode(content),
    mediaType: mediaType ?? "text/html; charset=utf-8",
    path: filePath ?? "index.html",
  };
}

async function requireSuccessfulUploads(
  pending: Promise<readonly Response[]>,
): Promise<void> {
  const responses = await pending;
  const failure = responses.find((response) => !response.ok);
  if (failure !== undefined) {
    throw new Error(`A staged test upload failed with HTTP ${failure.status}.`);
  }
}
