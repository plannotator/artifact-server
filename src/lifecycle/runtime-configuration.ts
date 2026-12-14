import {constants} from "node:fs";
import {access, readFile, stat} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";

import {Effect, Option, Redacted, Schema} from "effect";
import {getDomain} from "tldts";
import {
  defaultSessionLifetimeHours,
  maximumSessionLifetimeHours,
  SessionLifetimeHoursFromString,
  sessionLifetimeMillisecondsFromHours,
} from "../core/session-lifetime.js";
import {managedApiKeyCredentialPattern} from
  "../core/installation-identity.js";
import {
  loadNodeGitHistoryConfiguration,
  type NodeGitHistoryConfiguration,
} from "../git-history/node-git-history-configuration.js";
import type {
  GitHistoryProvider,
  GitHistoryProviderState,
} from "../git-history/git-history-capability.js";

import type {
  ObjectStorageProviderFactory,
  ObjectStorageProviderKind,
} from
  "../storage/object-storage-provider.js";
import {createAzureBlobObjectStorageProviderFactory} from
  "../storage/azure-blob-object-storage.js";
import {createGcsObjectStorageProviderFactory} from
  "../storage/gcs-object-storage.js";
import {regionFromRdsHostname} from "../storage/postgres-iam-auth.js";
import {
  createS3ObjectStorageProviderFactory,
  type S3ObjectStorageProviderConfig,
} from "../storage/s3-object-storage.js";
import {
  compactInstallationLayout,
  readCompactInstallation,
  type CompactInstallationMetadata,
} from "./compact-installation.js";
import {
  loadStagingCleanupPolicy,
  type StagingCleanupPolicy,
} from "./staging-cleanup.js";

const bearerCredentialSchema = Schema.String.check(
  Schema.isMinLength(32),
  Schema.isMaxLength(200),
  Schema.isPattern(managedApiKeyCredentialPattern),
);
const emailSchema = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u),
  Schema.isMaxLength(320),
);
const hostnameSchema = Schema.String.check(
  Schema.isPattern(/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u),
);
const installationIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u),
);
const gcpProjectIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u),
);
const requestLogSampleRateSchema = Schema.NumberFromString.check(
  Schema.isBetween({minimum: 0, maximum: 1}),
);
const postgresUrlSchema = Schema.String.check(
  Schema.isPattern(/^postgres(?:ql)?:\/\/[^\s]+$/u),
);
const linkedFilesModeSchema = Schema.Literals(["off", "on"]);
const databaseAuthenticationModeSchema = Schema.Literals(["password", "rds-iam"]);
const awsRegionSchema = Schema.String.check(
  Schema.isPattern(/^[a-z]{2}(?:-[a-z]+){1,2}-[0-9]{1,2}$/u),
);
const urlStringSchema = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^\s]+$/u),
);
const systemErrorSchema = Schema.Struct({code: Schema.optional(Schema.String)});

/** Runtime mode selected by one lifecycle command. */
export type DeploymentMode = "compact" | "external-storage";

/** Where a configured credential was loaded without exposing its value. */
export type CredentialSource =
  | "environment"
  | "file"
  | "generated_file"
  | "provider_chain";
type ConfiguredCredentialSource = "environment" | "file";

/** How the application authenticates to Postgres. */
export type DatabaseAuthentication =
  | {readonly kind: "password"}
  | {readonly kind: "rds-iam"; readonly region: string};

/** Parsed compact configuration used by serving and lifecycle commands. */
export interface CompactRuntimeConfiguration {
  readonly apiToken: Redacted.Redacted;
  readonly applicationOrigin: string;
  readonly bootstrapAdministratorEmail: string;
  readonly completedRequestLogSampleRate: number;
  readonly contentDomain: string;
  readonly dataDirectory: string;
  readonly deploymentMode: "compact";
  readonly hostname: string;
  readonly gitHistory: NodeGitHistoryConfiguration;
  readonly installation: CompactInstallationMetadata;
  readonly linkedFiles: "off" | "on";
  readonly linkRoots: readonly string[];
  readonly port: number;
  readonly readinessWithdrawalMilliseconds: number;
  readonly sessionLifetimeMilliseconds: number;
  readonly shutdownDeadlineMilliseconds: number;
  readonly stagingCleanupPolicy: StagingCleanupPolicy;
}

/** Parsed external-storage configuration used by serving and lifecycle commands. */
export interface ExternalStorageRuntimeConfiguration {
  readonly apiToken: Redacted.Redacted;
  readonly applicationOrigin: string;
  readonly bootstrapAdministratorEmail: string;
  readonly completedRequestLogSampleRate: number;
  readonly contentDomain: string;
  readonly credentialSources: Readonly<Record<
    "apiToken" | "database" | "objectStorageAccessKey" | "objectStorageSecret",
    CredentialSource
  >>;
  readonly databaseAuthentication: DatabaseAuthentication;
  readonly databaseUrl: Redacted.Redacted;
  readonly deploymentMode: "external-storage";
  readonly hostname: string;
  readonly gitHistory: NodeGitHistoryConfiguration;
  readonly installationId: string;
  readonly objectStorage: ObjectStorageProviderFactory;
  readonly port: number;
  readonly postgresMaxConnections: number;
  readonly readinessWithdrawalMilliseconds: number;
  readonly sessionLifetimeMilliseconds: number;
  readonly shutdownDeadlineMilliseconds: number;
  readonly stagingCleanupPolicy: StagingCleanupPolicy;
}

/** Minimum external-storage configuration required by migration commands. */
export interface ExternalMigrationConfiguration {
  readonly databaseAuthentication: DatabaseAuthentication;
  readonly databaseCredentialSource: CredentialSource;
  readonly databaseUrl: Redacted.Redacted;
  readonly installationId: string;
}

/** Public, credential-free summary emitted by `config check`. */
export interface RuntimeConfigurationSummary {
  readonly applicationOrigin: string;
  readonly contentDomain: string;
  readonly credentialSources: Readonly<Record<string, CredentialSource>>;
  readonly dataDirectory: string | null;
  readonly deploymentMode: DeploymentMode;
  readonly hostname: string;
  readonly gitHistory: {
    readonly issues: readonly {
      readonly field: string;
      readonly message: string;
      readonly reason: string;
    }[];
    readonly provider: GitHistoryProvider | null;
    readonly providerState: GitHistoryProviderState;
  };
  readonly installationId: string;
  readonly interactiveIdentityProvider: "local" | "oidc" | "workos";
  /** Present only when an OIDC directory sync is configured. */
  readonly oidcDirectory?: OidcDirectorySummary;
  /** Present only when generic OIDC group roles are configured. */
  readonly oidcGroupRoles?: OidcGroupRolesSummary;
  readonly objectStorageProvider: "filesystem" | ObjectStorageProviderKind;
  readonly port: number;
  readonly readinessWithdrawalMilliseconds: number;
  readonly shutdownDeadlineMilliseconds: number;
  readonly stagingCleanup: StagingCleanupPolicy;
  readonly status: "valid";
}

/** One expected runtime configuration or secret-loading failure. */
export class RuntimeConfigurationError extends Schema.TaggedError<RuntimeConfigurationError>()(
  "RuntimeConfigurationError",
  {
    field: Schema.String,
    message: Schema.String,
    reason: Schema.Literals([
      "conflicting_secret_sources",
      "incomplete_configuration",
      "invalid_origin",
      "invalid_value",
      "missing_value",
      "path_unavailable",
      "secret_unreadable",
    ]),
  },
) {}

/** Parse only the values required to inspect or migrate Postgres. */
export const parseExternalMigrationConfiguration = Effect.fn(
  "parseExternalMigrationConfiguration",
)(function*(
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<ExternalMigrationConfiguration, RuntimeConfigurationError> {
  const databaseUrl = yield* readSecret(
    environment,
    "ARTIFACT_SERVER_DATABASE_URL",
    postgresUrlSchema,
  );
  yield* assertPostgresUrl(Redacted.value(databaseUrl.value));
  const databaseAuthentication = yield* parseDatabaseAuthentication(
    environment,
    Redacted.value(databaseUrl.value),
  );
  return {
    databaseAuthentication,
    databaseCredentialSource: databaseCredentialSource(
      databaseAuthentication,
      databaseUrl.source,
    ),
    databaseUrl: databaseUrl.value,
    installationId: yield* parseRequiredEnvironment(
      "ARTIFACT_SERVER_INSTALLATION_ID",
      environment["ARTIFACT_SERVER_INSTALLATION_ID"],
      installationIdSchema,
    ),
  };
});

/** Parse and inspect the compact runtime before it opens a listener. */
export const parseCompactRuntimeConfiguration = Effect.fn(
  "parseCompactRuntimeConfiguration",
)(function*(input: {
  readonly dataDirectory: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly hostname: string;
  readonly port: string;
}): Effect.fn.Return<CompactRuntimeConfiguration, RuntimeConfigurationError> {
  const installation = yield* readCompactInstallation(input.dataDirectory).pipe(
    Effect.mapError((error) => new RuntimeConfigurationError({
      field: "ARTIFACT_SERVER_DATA",
      message: error.message,
      reason: "path_unavailable",
    })),
  );
  const layout = compactInstallationLayout(input.dataDirectory);
  yield* ensureRestoreIsComplete(layout.restoreIncompletePath);
  const apiToken = yield* readGeneratedSecret(
    layout.apiTokenPath,
    "ARTIFACT_SERVER_API_TOKEN",
    bearerCredentialSchema,
  );
  const applicationOrigin = yield* parseRequiredEnvironment(
    "ARTIFACT_SERVER_ORIGIN",
    input.environment["ARTIFACT_SERVER_ORIGIN"],
    urlStringSchema,
  );
  const contentDomain = yield* parseRequiredEnvironment(
    "ARTIFACT_SERVER_CONTENT_DOMAIN",
    input.environment["ARTIFACT_SERVER_CONTENT_DOMAIN"],
    hostnameSchema,
  );
  yield* assertBrowserIsolation(applicationOrigin, contentDomain);
  yield* ensureWritableDirectory(layout.dataDirectory);
  return {
    apiToken,
    applicationOrigin,
    bootstrapAdministratorEmail: installation.bootstrapAdministratorEmail,
    completedRequestLogSampleRate: yield* parseSampleRate(input.environment),
    contentDomain,
    dataDirectory: layout.dataDirectory,
    deploymentMode: "compact",
    gitHistory: yield* loadNodeGitHistoryConfiguration(input.environment),
    hostname: yield* parseHostname(input.hostname),
    installation,
    linkedFiles: yield* parseLinkedFilesMode(input.environment),
    linkRoots: yield* parseLinkRoots(input.environment),
    port: yield* parsePort(input.port),
    readinessWithdrawalMilliseconds: yield* parseMilliseconds(
      input.environment,
      "ARTIFACT_SERVER_READINESS_WITHDRAWAL_MS",
      1_000,
    ),
    sessionLifetimeMilliseconds: yield* parseSessionLifetime(input.environment),
    shutdownDeadlineMilliseconds: yield* parseMilliseconds(
      input.environment,
      "ARTIFACT_SERVER_SHUTDOWN_DEADLINE_MS",
      10_000,
    ),
    stagingCleanupPolicy: yield* parseStagingCleanupPolicy(input.environment),
  };
});

/** Parse external-storage configuration and secret files without connecting. */
export const parseExternalStorageRuntimeConfiguration = Effect.fn(
  "parseExternalStorageRuntimeConfiguration",
)(function*(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly hostname: string;
  readonly port: string;
}): Effect.fn.Return<
  ExternalStorageRuntimeConfiguration,
  RuntimeConfigurationError
> {
  const environment = input.environment;
  const applicationOrigin = yield* parseRequiredEnvironment(
    "ARTIFACT_SERVER_ORIGIN",
    environment["ARTIFACT_SERVER_ORIGIN"],
    urlStringSchema,
  );
  const contentDomain = yield* parseRequiredEnvironment(
    "ARTIFACT_SERVER_CONTENT_DOMAIN",
    environment["ARTIFACT_SERVER_CONTENT_DOMAIN"],
    hostnameSchema,
  );
  yield* assertBrowserIsolation(applicationOrigin, contentDomain);
  yield* assertLinkedFilesAreLocalOnly(yield* parseLinkedFilesMode(environment));
  const configuredObjectStorage = yield* parseObjectStorage(environment);
  const apiToken = yield* readSecret(
    environment,
    "ARTIFACT_SERVER_API_TOKEN",
    bearerCredentialSchema,
  );
  const databaseUrl = yield* readSecret(
    environment,
    "ARTIFACT_SERVER_DATABASE_URL",
    postgresUrlSchema,
  );
  yield* assertPostgresUrl(Redacted.value(databaseUrl.value));
  const databaseAuthentication = yield* parseDatabaseAuthentication(
    environment,
    Redacted.value(databaseUrl.value),
  );
  return {
    apiToken: apiToken.value,
    applicationOrigin,
    bootstrapAdministratorEmail: yield* parseRequiredEnvironment(
      "ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL",
      environment["ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL"],
      emailSchema,
    ),
    completedRequestLogSampleRate: yield* parseSampleRate(environment),
    contentDomain,
    credentialSources: {
      apiToken: apiToken.source,
      database: databaseCredentialSource(
        databaseAuthentication,
        databaseUrl.source,
      ),
      objectStorageAccessKey: configuredObjectStorage.accessKeySource,
      objectStorageSecret: configuredObjectStorage.secretSource,
    },
    databaseAuthentication,
    databaseUrl: databaseUrl.value,
    deploymentMode: "external-storage",
    gitHistory: yield* loadNodeGitHistoryConfiguration(environment),
    hostname: yield* parseHostname(input.hostname),
    installationId: yield* parseRequiredEnvironment(
      "ARTIFACT_SERVER_INSTALLATION_ID",
      environment["ARTIFACT_SERVER_INSTALLATION_ID"],
      installationIdSchema,
    ),
    objectStorage: configuredObjectStorage.factory,
    port: yield* parsePort(input.port),
    postgresMaxConnections: yield* parsePostgresMaxConnections(environment),
    readinessWithdrawalMilliseconds: yield* parseMilliseconds(
      environment,
      "ARTIFACT_SERVER_READINESS_WITHDRAWAL_MS",
      1_000,
    ),
    sessionLifetimeMilliseconds: yield* parseSessionLifetime(environment),
    shutdownDeadlineMilliseconds: yield* parseMilliseconds(
      environment,
      "ARTIFACT_SERVER_SHUTDOWN_DEADLINE_MS",
      10_000,
    ),
    stagingCleanupPolicy: yield* parseStagingCleanupPolicy(environment),
  };
});

interface ParsedObjectStorage {
  readonly accessKeySource: CredentialSource;
  readonly factory: ObjectStorageProviderFactory;
  readonly secretSource: CredentialSource;
}

function parseObjectStorage(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<ParsedObjectStorage, RuntimeConfigurationError> {
  const provider = environment["ARTIFACT_SERVER_OBJECT_STORAGE_PROVIDER"] ?? "s3";
  switch (provider) {
    case "azure-blob":
      return parseAzureBlobObjectStorage(environment);
    case "gcs":
      return parseGcsObjectStorage(environment);
    case "s3":
      return parseS3ObjectStorage(environment);
    default:
      return invalidValue(
        "ARTIFACT_SERVER_OBJECT_STORAGE_PROVIDER",
        `The object-storage provider ${provider} is not available in this build.`,
      );
  }
}

const parseAzureBlobObjectStorage = Effect.fn("parseAzureBlobObjectStorage")(
  function*(
    environment: NodeJS.ProcessEnv,
  ): Effect.fn.Return<ParsedObjectStorage, RuntimeConfigurationError> {
    const accountUrl = yield* parseRequiredEnvironment(
      "ARTIFACT_SERVER_AZURE_BLOB_ACCOUNT_URL",
      environment["ARTIFACT_SERVER_AZURE_BLOB_ACCOUNT_URL"],
      urlStringSchema,
    );
    yield* assertHttpsServiceUrl(
      "ARTIFACT_SERVER_AZURE_BLOB_ACCOUNT_URL",
      accountUrl,
    );
    return {
      accessKeySource: "provider_chain",
      factory: createAzureBlobObjectStorageProviderFactory({
        accountUrl,
        container: yield* parseRequiredEnvironment(
          "ARTIFACT_SERVER_AZURE_BLOB_CONTAINER",
          environment["ARTIFACT_SERVER_AZURE_BLOB_CONTAINER"],
          Schema.NonEmptyString,
        ),
      }),
      secretSource: "provider_chain",
    };
  },
);

const parseGcsObjectStorage = Effect.fn("parseGcsObjectStorage")(
  function*(
    environment: NodeJS.ProcessEnv,
  ): Effect.fn.Return<ParsedObjectStorage, RuntimeConfigurationError> {
    return {
      accessKeySource: "provider_chain",
      factory: createGcsObjectStorageProviderFactory({
        bucket: yield* parseRequiredEnvironment(
          "ARTIFACT_SERVER_GCS_BUCKET",
          environment["ARTIFACT_SERVER_GCS_BUCKET"],
          Schema.NonEmptyString,
        ),
        projectId: yield* parseRequiredEnvironment(
          "ARTIFACT_SERVER_GCS_PROJECT_ID",
          environment["ARTIFACT_SERVER_GCS_PROJECT_ID"],
          gcpProjectIdSchema,
        ),
      }),
      secretSource: "provider_chain",
    };
  },
);

const parseS3ObjectStorage = Effect.fn("parseS3ObjectStorage")(
  function*(
    environment: NodeJS.ProcessEnv,
  ): Effect.fn.Return<ParsedObjectStorage, RuntimeConfigurationError> {
    const forcePathStyle = environment["ARTIFACT_SERVER_S3_FORCE_PATH_STYLE"] ??
      "false";
    if (forcePathStyle !== "true" && forcePathStyle !== "false") {
      return yield* invalidValue(
        "ARTIFACT_SERVER_S3_FORCE_PATH_STYLE",
        "The S3 path-style setting must be true or false.",
      );
    }
    const accessKeyId = yield* loadOptionalCredential(
      environment,
      "ARTIFACT_SERVER_S3_ACCESS_KEY_ID",
      Schema.NonEmptyString,
    );
    const secretAccessKey = yield* loadOptionalCredential(
      environment,
      "ARTIFACT_SERVER_S3_SECRET_ACCESS_KEY",
      Schema.NonEmptyString,
    );
    if ((accessKeyId === null) !== (secretAccessKey === null)) {
      return yield* new RuntimeConfigurationError({
        field: "ARTIFACT_SERVER_S3_ACCESS_KEY_ID",
        message: "The S3 access key ID and secret access key must be configured together.",
        reason: "incomplete_configuration",
      });
    }
    const endpoint = environment["ARTIFACT_SERVER_S3_ENDPOINT"];
    const staticCredentials = accessKeyId === null || secretAccessKey === null
      ? {}
      : {
        accessKeyId: Redacted.value(accessKeyId.value),
        secretAccessKey: secretAccessKey.value,
      };
    const configuredEndpoint = endpoint === undefined
      ? {}
      : {
        endpoint: yield* parseRequiredEnvironment(
          "ARTIFACT_SERVER_S3_ENDPOINT",
          endpoint,
          urlStringSchema,
        ),
      };
    const config: S3ObjectStorageProviderConfig = {
      bucket: yield* parseRequiredEnvironment(
        "ARTIFACT_SERVER_S3_BUCKET",
        environment["ARTIFACT_SERVER_S3_BUCKET"],
        Schema.String.check(Schema.isMinLength(3)),
      ),
      forcePathStyle: forcePathStyle === "true",
      region: yield* parseRequiredEnvironment(
        "ARTIFACT_SERVER_S3_REGION",
        environment["ARTIFACT_SERVER_S3_REGION"],
        Schema.NonEmptyString,
      ),
      ...staticCredentials,
      ...configuredEndpoint,
    };
    if (config.endpoint !== undefined) {
      yield* assertHttpServiceUrl(
        "ARTIFACT_SERVER_S3_ENDPOINT",
        config.endpoint,
      );
    }
    return {
      accessKeySource: accessKeyId?.source ?? "provider_chain",
      factory: createS3ObjectStorageProviderFactory(config),
      secretSource: secretAccessKey?.source ?? "provider_chain",
    };
  },
);

/** Generic OIDC group roles as the configuration summary reports them. */
export interface OidcGroupRolesSummary {
  readonly administratorGroups: readonly string[];
  readonly claim: string;
  readonly memberGroups: readonly string[];
}

/** The credential-free part of one OIDC directory sync configuration. */
export interface OidcDirectorySummary {
  readonly adminBaseUrl: string;
  readonly clientId: string;
  readonly provider: string;
}

/** Render the safe, stable subset of one parsed runtime configuration. */
export function summarizeRuntimeConfiguration(
  configuration: CompactRuntimeConfiguration | ExternalStorageRuntimeConfiguration,
  interactiveIdentityProvider: "local" | "oidc" | "workos" = "local",
  oidcGroupRoles: OidcGroupRolesSummary | null = null,
  oidcDirectory: OidcDirectorySummary | null = null,
): RuntimeConfigurationSummary {
  let summary = runtimeConfigurationSummary(
    configuration,
    interactiveIdentityProvider,
  );
  if (oidcGroupRoles !== null) {
    summary = {
      ...summary,
      oidcGroupRoles: {
        administratorGroups: oidcGroupRoles.administratorGroups,
        claim: oidcGroupRoles.claim,
        memberGroups: oidcGroupRoles.memberGroups,
      },
    };
  }
  if (oidcDirectory !== null) {
    summary = {
      ...summary,
      oidcDirectory: {
        adminBaseUrl: oidcDirectory.adminBaseUrl,
        clientId: oidcDirectory.clientId,
        provider: oidcDirectory.provider,
      },
    };
  }
  return summary;
}

function runtimeConfigurationSummary(
  configuration: CompactRuntimeConfiguration | ExternalStorageRuntimeConfiguration,
  interactiveIdentityProvider: "local" | "oidc" | "workos",
): RuntimeConfigurationSummary {
  if (configuration.deploymentMode === "compact") {
    return {
      applicationOrigin: configuration.applicationOrigin,
      contentDomain: configuration.contentDomain,
      credentialSources: {
        apiToken: "generated_file",
      },
      dataDirectory: configuration.dataDirectory,
      deploymentMode: configuration.deploymentMode,
      gitHistory: gitHistorySummary(configuration.gitHistory),
      hostname: configuration.hostname,
      installationId: configuration.installation.installationId,
      interactiveIdentityProvider,
      objectStorageProvider: "filesystem",
      port: configuration.port,
      readinessWithdrawalMilliseconds:
        configuration.readinessWithdrawalMilliseconds,
      shutdownDeadlineMilliseconds: configuration.shutdownDeadlineMilliseconds,
      stagingCleanup: configuration.stagingCleanupPolicy,
      status: "valid",
    };
  }
  return {
    applicationOrigin: configuration.applicationOrigin,
    contentDomain: configuration.contentDomain,
    credentialSources: {
      ...configuration.credentialSources,
    },
    dataDirectory: null,
    deploymentMode: configuration.deploymentMode,
    gitHistory: gitHistorySummary(configuration.gitHistory),
    hostname: configuration.hostname,
    installationId: configuration.installationId,
    interactiveIdentityProvider,
    objectStorageProvider: configuration.objectStorage.kind,
    port: configuration.port,
    readinessWithdrawalMilliseconds:
      configuration.readinessWithdrawalMilliseconds,
    shutdownDeadlineMilliseconds: configuration.shutdownDeadlineMilliseconds,
    stagingCleanup: configuration.stagingCleanupPolicy,
    status: "valid",
  };
}

function gitHistorySummary(
  configuration: NodeGitHistoryConfiguration,
): RuntimeConfigurationSummary["gitHistory"] {
  return {
    issues: configuration.issues,
    provider: configuration.capability.provider,
    providerState: configuration.capability.providerState,
  };
}

function parseStagingCleanupPolicy(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<StagingCleanupPolicy, RuntimeConfigurationError> {
  return loadStagingCleanupPolicy(environment).pipe(
    Effect.mapError((cause) => new RuntimeConfigurationError({
      field: "ARTIFACT_SERVER_STAGING_CLEANUP",
      message: `The staging cleanup configuration is invalid: ${String(cause)}`,
      reason: "invalid_value",
    })),
  );
}

/** A credential plus its safe configuration-source label. */
export interface LoadedSecret {
  readonly source: ConfiguredCredentialSource;
  readonly value: Redacted.Redacted;
}

function readSecret<T>(
  environment: NodeJS.ProcessEnv,
  name: string,
  schema: Schema.ConstraintDecoder<T>,
): Effect.Effect<LoadedSecret, RuntimeConfigurationError> {
  return loadOptionalCredential(environment, name, schema).pipe(
    Effect.flatMap((value) => value === null
      ? missingValue(name)
      : Effect.succeed(value)),
  );
}

/** Load one optional direct or file-backed credential with conflict checks. */
export function loadOptionalCredential<T>(
  environment: NodeJS.ProcessEnv,
  name: string,
  schema: Schema.ConstraintDecoder<T>,
): Effect.Effect<LoadedSecret | null, RuntimeConfigurationError> {
  const direct = environment[name];
  const fileName = `${name}_FILE`;
  const filePath = environment[fileName];
  if (direct !== undefined && filePath !== undefined) {
    return new RuntimeConfigurationError({
      field: name,
      message: `${name} and ${fileName} cannot both be configured.`,
      reason: "conflicting_secret_sources",
    });
  }
  if (direct === undefined && filePath === undefined) return Effect.succeed(null);
  if (direct !== undefined) {
    return parseRequiredEnvironment(name, direct, schema).pipe(
      Effect.map((value) => ({
        source: "environment" as const,
        value: Redacted.make(String(value), {label: name}),
      })),
    );
  }
  if (filePath === undefined) return Effect.succeed(null);
  return Effect.tryPromise({
    try: () => readFile(path.resolve(filePath), "utf8"),
    catch: () => new RuntimeConfigurationError({
      field: fileName,
      message: `The secret file for ${name} cannot be read.`,
      reason: "secret_unreadable",
    }),
  }).pipe(
    Effect.map((value) => value.trim()),
    Effect.flatMap((value) => parseRequiredEnvironment(name, value, schema)),
    Effect.map((value) => ({
      source: "file" as const,
      value: Redacted.make(String(value), {label: name}),
    })),
  );
}

function readGeneratedSecret<T>(
  filePath: string,
  name: string,
  schema: Schema.ConstraintDecoder<T>,
): Effect.Effect<Redacted.Redacted, RuntimeConfigurationError> {
  return Effect.tryPromise({
    try: async () => {
      const metadata = await stat(filePath);
      if (process.platform !== "win32" && (metadata.mode & 0o077) !== 0) {
        throw new Error("generated secret permissions are too broad");
      }
      return readFile(filePath, "utf8");
    },
    catch: () => new RuntimeConfigurationError({
      field: name,
      message: `The generated secret file for ${name} cannot be read.`,
      reason: "secret_unreadable",
    }),
  }).pipe(
    Effect.map((value) => value.trim()),
    Effect.flatMap((value) => parseRequiredEnvironment(name, value, schema)),
    Effect.map((value) => Redacted.make(String(value), {label: name})),
  );
}

function parseRequiredEnvironment<T>(
  field: string,
  value: string | undefined,
  schema: Schema.ConstraintDecoder<T>,
): Effect.Effect<T, RuntimeConfigurationError> {
  if (value === undefined || value === "") {
    return missingValue(field);
  }
  return Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => new RuntimeConfigurationError({
      field,
      message: `${field} has an invalid value.`,
      reason: "invalid_value",
    })),
  );
}

function parseSampleRate(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<number, RuntimeConfigurationError> {
  return parseRequiredEnvironment(
    "ARTIFACT_SERVER_REQUEST_LOG_SAMPLE_RATE",
    environment["ARTIFACT_SERVER_REQUEST_LOG_SAMPLE_RATE"] ?? "0.05",
    requestLogSampleRateSchema,
  );
}

function parseMilliseconds(
  environment: NodeJS.ProcessEnv,
  field: string,
  fallback: number,
): Effect.Effect<number, RuntimeConfigurationError> {
  const value = environment[field] ?? String(fallback);
  const milliseconds = Number(value);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
    return invalidValue(
      field,
      `${field} must be a non-negative integer number of milliseconds.`,
    );
  }
  return Effect.succeed(milliseconds);
}

function parseSessionLifetime(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<number, RuntimeConfigurationError> {
  const field = "ARTIFACT_SERVER_SESSION_LIFETIME_HOURS";
  return Schema.decodeUnknownEffect(SessionLifetimeHoursFromString)(
    environment[field] ?? String(defaultSessionLifetimeHours),
  ).pipe(
    Effect.map(sessionLifetimeMillisecondsFromHours),
    Effect.catch(() =>
      invalidValue(
        field,
        `${field} must be an integer from 1 through ${maximumSessionLifetimeHours}.`,
      )),
  );
}

function parsePostgresMaxConnections(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<number, RuntimeConfigurationError> {
  const field = "ARTIFACT_SERVER_POSTGRES_MAX_CONNECTIONS";
  const value = environment[field] ?? "10";
  const maxConnections = Number(value);
  if (
    !Number.isSafeInteger(maxConnections) ||
    maxConnections < 1 || maxConnections > 100
  ) {
    return invalidValue(
      field,
      `${field} must be an integer from 1 through 100.`,
    );
  }
  return Effect.succeed(maxConnections);
}

/** Parse `ARTIFACT_SERVER_LINKED_FILES` for any local-server entry point. */
export function parseLinkedFilesMode(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<"off" | "on", RuntimeConfigurationError> {
  return parseRequiredEnvironment(
    "ARTIFACT_SERVER_LINKED_FILES",
    environment["ARTIFACT_SERVER_LINKED_FILES"] ?? "off",
    linkedFilesModeSchema,
  );
}

function assertLinkedFilesAreLocalOnly(
  linkedFiles: "off" | "on",
): Effect.Effect<void, RuntimeConfigurationError> {
  if (linkedFiles === "off") return Effect.void;
  return invalidValue(
    "ARTIFACT_SERVER_LINKED_FILES",
    "ARTIFACT_SERVER_LINKED_FILES can only be enabled on the local deployment runtime; external-storage deployments must leave it off.",
  );
}

/** Parse `ARTIFACT_SERVER_LINK_ROOTS` for any local-server entry point. */
export function parseLinkRoots(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<readonly string[], RuntimeConfigurationError> {
  const field = "ARTIFACT_SERVER_LINK_ROOTS";
  const value = environment[field];
  if (value === undefined || value === "") return Effect.succeed([homedir()]);
  const roots = value.split(":");
  return roots.every((root) => root !== "" && path.isAbsolute(root))
    ? Effect.succeed(roots)
    : invalidValue(
      field,
      `${field} must be a colon-separated list of absolute directory paths.`,
    );
}

function parseHostname(
  value: string,
): Effect.Effect<string, RuntimeConfigurationError> {
  if (value === "0.0.0.0" || value === "127.0.0.1" || value === "::1") {
    return Effect.succeed(value);
  }
  return parseRequiredEnvironment("ARTIFACT_SERVER_HOST", value, hostnameSchema);
}

function parsePort(
  value: string,
): Effect.Effect<number, RuntimeConfigurationError> {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return invalidValue(
      "ARTIFACT_SERVER_PORT",
      "The port must be an integer between 0 and 65535.",
    );
  }
  return Effect.succeed(port);
}

function assertPostgresUrl(
  value: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  let databaseUrl: URL;
  try {
    databaseUrl = new URL(value);
  } catch {
    return invalidValue(
      "ARTIFACT_SERVER_DATABASE_URL",
      "The database URL must be a valid postgres:// or postgresql:// URL.",
    );
  }
  return databaseUrl.protocol === "postgres:" ||
    databaseUrl.protocol === "postgresql:"
    ? Effect.void
    : invalidValue(
      "ARTIFACT_SERVER_DATABASE_URL",
      "The database URL must use postgres:// or postgresql://.",
    );
}

/** Postgres URL parameters that would override the host, port, or user an IAM token is signed for. */
const rdsIamForbiddenUrlParameters = [
  "host",
  "password",
  "port",
  "user",
] as const;

/**
 * Parse `ARTIFACT_SERVER_DATABASE_AUTH` and, for `rds-iam`, check that the URL
 * can carry an IAM token: it names the user and keeps TLS on, and has no
 * password or override that would sign a token for a different target. The
 * token's region is the RDS host's, or the caller's `AWS_REGION`.
 */
function parseDatabaseAuthentication(
  environment: NodeJS.ProcessEnv,
  databaseUrl: string,
): Effect.Effect<DatabaseAuthentication, RuntimeConfigurationError> {
  return Effect.gen(function*() {
    const mode = yield* parseRequiredEnvironment(
      "ARTIFACT_SERVER_DATABASE_AUTH",
      environment["ARTIFACT_SERVER_DATABASE_AUTH"] ?? "password",
      databaseAuthenticationModeSchema,
    );
    if (mode === "password") return {kind: "password"} as const;
    const url = new URL(databaseUrl);
    const field = "ARTIFACT_SERVER_DATABASE_URL";
    if (url.password !== "") {
      return yield* invalidValue(
        field,
        "The database URL must not contain a password with ARTIFACT_SERVER_DATABASE_AUTH=rds-iam; the password is an IAM token.",
      );
    }
    if (url.hostname === "" || url.username === "") {
      return yield* invalidValue(
        field,
        "The database URL must name the host and the database user with ARTIFACT_SERVER_DATABASE_AUTH=rds-iam.",
      );
    }
    const overriding = rdsIamForbiddenUrlParameters.filter(
      (parameter) => url.searchParams.has(parameter),
    );
    if (overriding.length > 0) {
      return yield* invalidValue(
        field,
        `The database URL must not set ${overriding.join(", ")} as a query parameter with ARTIFACT_SERVER_DATABASE_AUTH=rds-iam.`,
      );
    }
    const sslMode = url.searchParams.get("sslmode");
    if (
      sslMode !== "require" && sslMode !== "verify-ca" &&
      sslMode !== "verify-full"
    ) {
      return yield* invalidValue(
        field,
        "The database URL must set sslmode=verify-full (or require or verify-ca) with ARTIFACT_SERVER_DATABASE_AUTH=rds-iam; IAM tokens are never sent without TLS.",
      );
    }
    // An Amazon RDS endpoint names its region, which is exact. A custom DNS name
    // cannot be parsed, so the caller's AWS region setting names it instead.
    const region = regionFromRdsHostname(url.hostname) ??
      (yield* ambientAwsRegion(environment));
    return {kind: "rds-iam", region} as const;
  });
}

/** `AWS_REGION`, else `AWS_DEFAULT_REGION`: the caller's AWS region setting. */
function ambientAwsRegion(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<string, RuntimeConfigurationError> {
  const field = environment["AWS_REGION"] ? "AWS_REGION" : "AWS_DEFAULT_REGION";
  const value = environment[field];
  if (value === undefined || value === "") {
    return new RuntimeConfigurationError({
      field: "AWS_REGION",
      message: "The database host does not name an AWS region, so AWS_REGION (or AWS_DEFAULT_REGION) must be set to the region of the RDS instance.",
      reason: "missing_value",
    });
  }
  return parseRequiredEnvironment(field, value, awsRegionSchema);
}

function databaseCredentialSource(
  authentication: DatabaseAuthentication,
  urlSource: ConfiguredCredentialSource,
): CredentialSource {
  return authentication.kind === "rds-iam" ? "provider_chain" : urlSource;
}

function assertHttpServiceUrl(
  field: string,
  value: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  let serviceUrl: URL;
  try {
    serviceUrl = new URL(value);
  } catch {
    return invalidValue(field, `${field} must be a valid HTTP or HTTPS URL.`);
  }
  if (
    (serviceUrl.protocol !== "http:" && serviceUrl.protocol !== "https:") ||
    serviceUrl.username !== "" || serviceUrl.password !== ""
  ) {
    return invalidValue(
      field,
      `${field} must use HTTP or HTTPS and cannot contain credentials.`,
    );
  }
  return Effect.void;
}

function assertHttpsServiceUrl(
  field: string,
  value: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  let serviceUrl: URL;
  try {
    serviceUrl = new URL(value);
  } catch {
    return invalidValue(field, `${field} must be a valid HTTPS URL.`);
  }
  if (
    serviceUrl.protocol !== "https:" ||
    serviceUrl.username !== "" || serviceUrl.password !== ""
  ) {
    return invalidValue(
      field,
      `${field} must use HTTPS and cannot contain credentials.`,
    );
  }
  return Effect.void;
}

function assertBrowserIsolation(
  applicationOrigin: string,
  contentDomain: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  let origin: URL;
  try {
    origin = new URL(applicationOrigin);
  } catch {
    return invalidValue(
      "ARTIFACT_SERVER_ORIGIN",
      "The application origin must be an absolute HTTP or HTTPS URL.",
      "invalid_origin",
    );
  }
  if (
    origin.username !== "" || origin.password !== "" ||
    origin.pathname !== "/" || origin.search !== "" || origin.hash !== ""
  ) {
    return invalidValue(
      "ARTIFACT_SERVER_ORIGIN",
      "The application origin cannot contain credentials, a path, query, or fragment.",
      "invalid_origin",
    );
  }
  if (origin.protocol !== "https:") {
    return invalidValue(
      "ARTIFACT_SERVER_ORIGIN",
      "Compact and external-storage application origins must use HTTPS.",
      "invalid_origin",
    );
  }
  const applicationDomain = getDomain(origin.hostname, {allowPrivateDomains: true});
  const publishedDomain = getDomain(contentDomain, {allowPrivateDomains: true});
  if (
    applicationDomain === null || publishedDomain === null ||
    applicationDomain === publishedDomain
  ) {
    return invalidValue(
      "ARTIFACT_SERVER_CONTENT_DOMAIN",
      "The application and published content must use different registrable domains.",
      "invalid_origin",
    );
  }
  return Effect.void;
}

function ensureWritableDirectory(
  dataDirectory: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  return Effect.tryPromise({
    try: async () => {
      const metadata = await stat(dataDirectory);
      if (!metadata.isDirectory()) throw new Error("not a directory");
      await access(dataDirectory, constants.R_OK | constants.W_OK);
    },
    catch: () => new RuntimeConfigurationError({
      field: "ARTIFACT_SERVER_DATA",
      message: "The compact data directory is not a writable directory.",
      reason: "path_unavailable",
    }),
  });
}

function ensureRestoreIsComplete(
  markerPath: string,
): Effect.Effect<void, RuntimeConfigurationError> {
  return Effect.tryPromise({
    try: async () => {
      try {
        await access(markerPath, constants.F_OK);
      } catch (error) {
        const parsed = Schema.decodeUnknownOption(systemErrorSchema)(error);
        if (Option.isSome(parsed) && parsed.value.code === "ENOENT") return;
        throw error;
      }
      throw new Error("compact restore is incomplete");
    },
    catch: () => new RuntimeConfigurationError({
      field: "ARTIFACT_SERVER_DATA",
      message: "The compact data directory contains an incomplete restore.",
      reason: "path_unavailable",
    }),
  });
}

function missingValue(
  field: string,
): Effect.Effect<never, RuntimeConfigurationError> {
  return new RuntimeConfigurationError({
    field,
    message: `${field} is required.`,
    reason: "missing_value",
  });
}

function invalidValue(
  field: string,
  message: string,
  reason: "invalid_origin" | "invalid_value" = "invalid_value",
): Effect.Effect<never, RuntimeConfigurationError> {
  return new RuntimeConfigurationError({field, message, reason});
}
