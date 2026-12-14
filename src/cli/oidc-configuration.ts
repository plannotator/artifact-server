import {type Redacted, Schema} from "effect";
import {z} from "zod";

import type {ExternalIdentityAdmissionPolicy} from
  "../core/installation-identity.js";
import {parseOidcAdmissionPolicy} from "../identity/oidc-admission-policy.js";
import {defaultOidcScopes} from "../identity/oidc-identity-provider.js";
import {requireOidcIssuer} from "../identity/oidc-issuer.js";
import {
  parseOidcScopeList,
  requireMcpAccessScopes,
} from "../identity/oidc-mcp-scopes.js";
import {requireOidcSubjectClaim} from "../identity/oidc-subject.js";
import {
  loadOptionalCredential,
  type LoadedSecret,
} from "../lifecycle/runtime-configuration.js";
import {runCliEffect} from "./run-cli-effect.js";

const oidcEnvironmentSchema = z.object({
  ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL: z.email().optional(),
  ARTIFACT_SERVER_OIDC_AUTO_ADMIT: z.string().optional(),
  ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS: z.string().optional(),
  ARTIFACT_SERVER_OIDC_CLIENT_ID: z.string().min(1).optional(),
  ARTIFACT_SERVER_OIDC_ISSUER: z.string().min(1).optional(),
  ARTIFACT_SERVER_OIDC_MCP_AUDIENCE: z.string().trim().regex(/^\S+$/u, {
    message: "ARTIFACT_SERVER_OIDC_MCP_AUDIENCE must be one audience value.",
  }).optional(),
  ARTIFACT_SERVER_OIDC_MCP_SCOPES: z.string().trim().min(1).optional(),
  ARTIFACT_SERVER_OIDC_SCOPES: z.string().min(1).optional(),
  ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM: z.string().min(1).optional(),
  ARTIFACT_SERVER_ORIGIN: z.url().optional(),
});

/** Complete optional generic OIDC browser-login configuration. */
export interface OidcConfiguration {
  readonly applicationOrigin: string;
  readonly bootstrapAdministratorEmail: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted | null;
  readonly externalIdentityAdmissionPolicy?: ExternalIdentityAdmissionPolicy;
  readonly issuer: string;
  readonly mcpAudience?: string;
  readonly mcpScopes?: string;
  readonly scopes: string;
  readonly subjectClaim?: string;
}

/** Load all-or-nothing OIDC settings, including a file-backed client secret. */
export async function loadOidcConfiguration(
  environment: NodeJS.ProcessEnv,
): Promise<OidcConfiguration | null> {
  const parsed = oidcEnvironmentSchema.parse(environment);
  const clientSecret = await runCliEffect(loadOptionalCredential(
    environment,
    "ARTIFACT_SERVER_OIDC_CLIENT_SECRET",
    Schema.NonEmptyString,
  ));
  if (
    clientSecret === null &&
    parsed.ARTIFACT_SERVER_OIDC_CLIENT_ID === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_ISSUER === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_MCP_AUDIENCE === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_MCP_SCOPES === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_SCOPES === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_AUTO_ADMIT === undefined &&
    parsed.ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS === undefined
  ) {
    return null;
  }
  const requiredValues = [
    parsed.ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL,
    parsed.ARTIFACT_SERVER_ORIGIN,
    parsed.ARTIFACT_SERVER_OIDC_CLIENT_ID,
    parsed.ARTIFACT_SERVER_OIDC_ISSUER,
  ];
  if (requiredValues.some((value) => value === undefined)) {
    throw new Error(
      "Generic OIDC authentication requires ARTIFACT_SERVER_ORIGIN, ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL, ARTIFACT_SERVER_OIDC_ISSUER, and ARTIFACT_SERVER_OIDC_CLIENT_ID. ARTIFACT_SERVER_OIDC_CLIENT_SECRET or ARTIFACT_SERVER_OIDC_CLIENT_SECRET_FILE, ARTIFACT_SERVER_OIDC_SCOPES, ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM, ARTIFACT_SERVER_OIDC_MCP_AUDIENCE, ARTIFACT_SERVER_OIDC_MCP_SCOPES, ARTIFACT_SERVER_OIDC_AUTO_ADMIT, and ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS are optional.",
    );
  }
  const issuer = requireOidcIssuer(
    requireString(parsed.ARTIFACT_SERVER_OIDC_ISSUER),
    "ARTIFACT_SERVER_OIDC_ISSUER",
  );
  const policy = parseOidcAdmissionPolicy(
    issuer,
    parsed.ARTIFACT_SERVER_OIDC_AUTO_ADMIT,
    parsed.ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS,
  );
  let configuration: OidcConfiguration = {
    applicationOrigin: requireString(parsed.ARTIFACT_SERVER_ORIGIN),
    bootstrapAdministratorEmail: requireString(
      parsed.ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL,
    ),
    clientId: requireString(parsed.ARTIFACT_SERVER_OIDC_CLIENT_ID),
    clientSecret: credentialOrNull(clientSecret),
    issuer,
    scopes: parsed.ARTIFACT_SERVER_OIDC_SCOPES ?? defaultOidcScopes,
  };
  if (parsed.ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM !== undefined) {
    configuration = {
      ...configuration,
      subjectClaim: requireOidcSubjectClaim(
        parsed.ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM,
        "ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM",
      ),
    };
  }
  if (parsed.ARTIFACT_SERVER_OIDC_MCP_AUDIENCE !== undefined) {
    requireMcpAccessScopes(
      parseOidcScopeList(parsed.ARTIFACT_SERVER_OIDC_MCP_SCOPES),
      {
        audience: "ARTIFACT_SERVER_OIDC_MCP_AUDIENCE",
        scopes: "ARTIFACT_SERVER_OIDC_MCP_SCOPES",
      },
    );
    configuration = {
      ...configuration,
      mcpAudience: parsed.ARTIFACT_SERVER_OIDC_MCP_AUDIENCE,
    };
  }
  if (parsed.ARTIFACT_SERVER_OIDC_MCP_SCOPES !== undefined) {
    configuration = {
      ...configuration,
      mcpScopes: parsed.ARTIFACT_SERVER_OIDC_MCP_SCOPES,
    };
  }
  if (policy !== null) {
    configuration = {...configuration, externalIdentityAdmissionPolicy: policy};
  }
  return configuration;
}

/**
 * Refuse an installation that configures WorkOS and generic OIDC together.
 *
 * Presence of any variable in either family selects that provider, matching the
 * Cloudflare worker guard: a leftover `ARTIFACT_SERVER_WORKOS_ISSUER` beside a
 * complete OIDC family must fail startup rather than boot silently on OIDC.
 */
export function assertAtMostOneBrowserLoginProvider(
  environment: NodeJS.ProcessEnv,
): void {
  if (
    !hasBrowserLoginVariable(environment, "ARTIFACT_SERVER_WORKOS_") ||
    !hasBrowserLoginVariable(environment, "ARTIFACT_SERVER_OIDC_")
  ) {
    return;
  }
  throw new Error(
    "One installation has one browser-login provider: configure ARTIFACT_SERVER_WORKOS_* or ARTIFACT_SERVER_OIDC_*, not both.",
  );
}

function hasBrowserLoginVariable(
  environment: NodeJS.ProcessEnv,
  prefix: string,
): boolean {
  return Object.entries(environment).some(([name, value]) =>
    name.startsWith(prefix) && value !== undefined && (
      value.trim() !== "" ||
      name === "ARTIFACT_SERVER_OIDC_AUTO_ADMIT" ||
      name === "ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS"
    )
  );
}

function credentialOrNull(value: LoadedSecret | null): Redacted.Redacted | null {
  return value === null ? null : value.value;
}

function requireString(value: string | undefined): string {
  if (value === undefined) throw new Error("A required OIDC value is missing.");
  return value;
}
