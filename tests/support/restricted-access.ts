import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import {z} from "zod";

import {signInAdministrator} from "./agent-dispatch.js";
import {publishNew} from "./publishing.js";
import type {RunningTestServer, TestInstallation} from "./runtime-harness.js";

/** Every capability an API key can carry. */
export const allCapabilities = [
  "agent:connect",
  "artifact:create",
  "artifact:manage:any",
  "artifact:publish:any",
  "artifact:read",
  "comment:write",
  "content-session:issue",
] as const;

export const artifactSchema = z.object({
  accessSetting: z.enum(["account_required", "public_link", "restricted"]),
  currentVersionId: z.string(),
  id: z.string(),
  name: z.string(),
  ownerPrincipalId: z.string().nullable(),
  projectId: z.string(),
}).loose();
export type TestArtifact = z.infer<typeof artifactSchema>;

const artifactEnvelopeSchema = z.object({artifact: artifactSchema}).loose();
const artifactPageSchema = z.object({
  artifacts: z.array(z.object({artifact: artifactSchema}).loose()),
}).loose();
const memberSchema = z.object({member: z.object({id: z.string()}).loose()}).loose();
const issuedKeySchema = z.object({
  apiKey: z.object({principalId: z.string()}).loose(),
  token: z.string().startsWith("as_key_"),
}).loose();
export const errorSchema = z.object({
  error: z.object({code: z.string(), message: z.string()}).loose(),
}).loose();

/** A caller that authenticates with an API key. */
export interface KeyActor {
  readonly id: string;
  /** The member the key belongs to, or null for a service key. */
  readonly memberId: string | null;
  readonly token: string;
}

/** One browser session's cookie header and CSRF token. */
export interface ApplicationCookies {
  readonly csrf: string;
  readonly header: string;
}

/** A person signed in through a browser session. */
export interface BrowserActor {
  readonly cookies: ApplicationCookies;
  readonly id: string;
}

export type Actor = KeyActor | BrowserActor;

/** Request bodies sent by these tests: flags, strings, and string lists. */
export type RequestBody = Readonly<Record<string, boolean | string | readonly string[]>>;

/** Request options for one call. */
export interface CallOptions {
  readonly idempotencyKey?: string;
  readonly json?: boolean;
}

/** Actors and requests used by the restricted-access conformance tests. */
export class RestrictedAccessClient {
  readonly administrator: BrowserActor;
  readonly server: RunningTestServer;

  private constructor(server: RunningTestServer, administrator: BrowserActor) {
    this.server = server;
    this.administrator = administrator;
  }

  /** Sign the local-owner administrator in through a browser session. */
  static async start(
    server: RunningTestServer,
    installation: TestInstallation,
  ): Promise<RestrictedAccessClient> {
    const cookies = await signInAdministrator(server, installation);
    return new RestrictedAccessClient(server, {cookies, id: "administrator"});
  }

  /** Admit one member and issue a key bound to them. */
  async member(displayName: string, email: string): Promise<KeyActor> {
    const admitted = await fetch(`${this.server.baseUrl}/api/v1/members`, {
      body: JSON.stringify({displayName, email}),
      headers: this.headersFor(this.administrator, {json: true}),
      method: "POST",
    });
    if (admitted.status !== 201) {
      throw new Error(`Admitting ${email} failed with ${admitted.status}.`);
    }
    const memberId = memberSchema.parse(await admitted.json()).member.id;
    return this.issueKey(memberId, `${displayName}'s key`);
  }

  /** Issue one key with every capability, bound to a member or not. */
  async issueKey(memberId: string | null, name: string): Promise<KeyActor> {
    const body = memberId === null
      ? {capabilities: [...allCapabilities], expiresAt: "2099-01-01T00:00:00.000Z", name}
      : {
        capabilities: [...allCapabilities],
        expiresAt: "2099-01-01T00:00:00.000Z",
        memberId,
        name,
      };
    const response = await fetch(`${this.server.baseUrl}/api/v1/api-keys`, {
      body: JSON.stringify(body),
      headers: this.headersFor(this.administrator, {json: true}),
      method: "POST",
    });
    if (response.status !== 201) {
      throw new Error(`Issuing ${name} failed with ${response.status}.`);
    }
    const issued = issuedKeySchema.parse(await response.json());
    return {id: issued.apiKey.principalId, memberId, token: issued.token};
  }

  /** Publish one single-file artifact as a key holder. */
  async publish(
    actor: KeyActor,
    installation: TestInstallation,
    name: string,
    accessSetting: "account_required" | "public_link" | "restricted",
  ): Promise<{readonly artifact: TestArtifact; readonly versionUrl: string}> {
    const published = await publishNew(
      this.server,
      {...installation, apiToken: actor.token},
      {
        accessSetting,
        content: `<!doctype html><title>${name}</title><p>${name}</p>`,
        idempotencyKey: `publish-${crypto.randomUUID()}`,
        name,
      },
    );
    return {
      artifact: artifactSchema.parse(published.body.artifact),
      versionUrl: published.body.links.version,
    };
  }

  /** Read one artifact, failing unless the caller may see it. */
  async read(actor: Actor, artifactId: string): Promise<TestArtifact> {
    const response = await this.api(actor, "GET", `/api/v1/artifacts/${artifactId}`);
    if (response.status !== 200) {
      throw new Error(`Reading ${artifactId} failed with ${response.status}.`);
    }
    return artifactEnvelopeSchema.parse(await response.json()).artifact;
  }

  /** The names one listing query returns to the caller. */
  async listedNames(actor: Actor, query = ""): Promise<string[]> {
    const response = await this.api(actor, "GET", `/api/v1/artifacts${query}`);
    if (response.status !== 200) {
      throw new Error(`Listing failed with ${response.status}.`);
    }
    return artifactPageSchema.parse(await response.json()).artifacts
      .map(({artifact}) => artifact.name);
  }

  /** Send one API request; mutations get a fresh idempotency key. */
  api(
    actor: Actor | null,
    method: string,
    path: string,
    body?: RequestBody,
    options: CallOptions = {},
  ): Promise<Response> {
    const headers = actor === null
      ? new Headers()
      : this.headersFor(actor, {
        idempotencyKey: options.idempotencyKey ?? crypto.randomUUID(),
        json: body !== undefined,
      });
    return fetch(new URL(path, this.server.baseUrl), {
      body: body === undefined ? null : JSON.stringify(body),
      headers,
      method,
    });
  }

  /** Call one MCP tool and return its structured result. */
  async mcp(
    actor: KeyActor,
    name: string,
    toolArguments: Readonly<Record<string, number | string | null>>,
  ): Promise<McpToolAnswer> {
    const protocolVersion = "2026-07-28";
    const response = await fetch(new URL("/mcp", this.server.baseUrl), {
      body: JSON.stringify({
        id: crypto.randomUUID(),
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: {},
            [CLIENT_INFO_META_KEY]: {name: "restricted-access-test", version: "1"},
            [PROTOCOL_VERSION_META_KEY]: protocolVersion,
          },
          arguments: toolArguments,
          name,
        },
      }),
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${actor.token}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": protocolVersion,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      method: "POST",
    });
    if (response.status !== 200) {
      throw new Error(`MCP ${name} failed with HTTP ${response.status}.`);
    }
    const result = mcpResponseSchema.parse(await response.json()).result;
    return {
      isError: result.isError ?? false,
      structured: result.structuredContent ?? result.content,
    };
  }

  headersFor(actor: Actor, options: CallOptions = {}): Headers {
    const headers = "cookies" in actor
      ? new Headers({
        Cookie: actor.cookies.header,
        Origin: this.server.baseUrl,
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
        "X-CSRF-Token": actor.cookies.csrf,
      })
      : new Headers({Authorization: `Bearer ${actor.token}`});
    if (options.json === true) headers.set("Content-Type", "application/json");
    if (options.idempotencyKey !== undefined) {
      headers.set("Idempotency-Key", options.idempotencyKey);
    }
    return headers;
  }
}

const mcpResponseSchema = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.unknown(),
    structuredContent: z.unknown().optional(),
  }).loose(),
}).loose();

/** One MCP tool answer, success or failure. */
export interface McpToolAnswer {
  readonly isError: boolean;
  readonly structured: unknown;
}

/** One HTTP answer reduced to what must match between hidden and unknown. */
export interface ObservedAnswer {
  readonly body: string;
  readonly status: number;
}

/** Read the status and body that a hidden artifact must share with an unknown one. */
export async function observe(response: Response): Promise<ObservedAnswer> {
  return {body: await response.text(), status: response.status};
}

/** An artifact id that names nothing in any installation. */
export const unknownArtifactId = "art_00000000-0000-4000-8000-000000000000";
