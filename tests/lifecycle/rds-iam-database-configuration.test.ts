import {Effect, Redacted} from "effect";
import {describe, expect, test} from "vitest";

import {
  parseExternalMigrationConfiguration,
  parseExternalStorageRuntimeConfiguration,
  summarizeRuntimeConfiguration,
} from "../../src/lifecycle/runtime-configuration.js";
import {regionFromRdsHostname} from "../../src/storage/postgres-iam-auth.js";
import {createRdsIamTokenGenerator} from "../../src/storage/postgres-rds-iam-signer.js";

const rdsHost = "artifact-server.abcdefghijkl.us-east-1.rds.amazonaws.com";
const iamUrl =
  `postgres://artifact_server_app@${rdsHost}:5432/artifactserver?sslmode=verify-full`;

describe("RDS IAM database authentication configuration", () => {
  test("password authentication through the URL stays the default", async () => {
    const configuration = await parseRuntime({});
    expect(configuration.databaseAuthentication).toEqual({kind: "password"});
    expect(summarizeRuntimeConfiguration(configuration).credentialSources["database"])
      .toBe("environment");
    expect(Redacted.value(configuration.databaseUrl))
      .toBe("postgres://user:secret@localhost/artifacts");
  });

  test("rds-iam takes the user, host, database, and region from a password-free RDS URL and reads credentials from the AWS provider chain", async () => {
    const environment = {
      ARTIFACT_SERVER_DATABASE_AUTH: "rds-iam",
      ARTIFACT_SERVER_DATABASE_URL: iamUrl,
    };
    const configuration = await parseRuntime(environment);
    expect(configuration.databaseAuthentication)
      .toEqual({kind: "rds-iam", region: "us-east-1"});
    expect(Redacted.value(configuration.databaseUrl)).toBe(iamUrl);
    const summary = summarizeRuntimeConfiguration(configuration);
    expect(summary.credentialSources["database"]).toBe("provider_chain");
    expect(JSON.stringify(summary)).not.toContain("artifact_server_app");

    const migration = await Effect.runPromise(
      parseExternalMigrationConfiguration({
        ...environment,
        ARTIFACT_SERVER_INSTALLATION_ID: "test-installation",
      }),
    );
    expect(migration.databaseAuthentication)
      .toEqual({kind: "rds-iam", region: "us-east-1"});
    expect(migration.databaseCredentialSource).toBe("provider_chain");
  });

  test.each([
    {
      name: "a URL that still carries a password",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app:hunter2-secret@${rdsHost}/artifactserver?sslmode=verify-full`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a URL without a database user",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://${rdsHost}/artifactserver?sslmode=verify-full`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a URL without sslmode",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "sslmode=disable",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=disable`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "sslmode=prefer",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=prefer`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a host query parameter that overrides the signed host",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=verify-full&host=other.example`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a user query parameter that overrides the signed user",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=verify-full&user=postgres`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a port query parameter that overrides the signed port",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=verify-full&port=6543`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
    {
      name: "a password query parameter",
      environment: {
        ARTIFACT_SERVER_DATABASE_URL:
          `postgres://artifact_server_app@${rdsHost}/artifactserver?sslmode=verify-full&password=hunter2-secret`,
      },
      field: "ARTIFACT_SERVER_DATABASE_URL",
    },
  ])("rds-iam refuses $name", async ({environment, field}) => {
    const failure = await Effect.runPromise(Effect.flip(
      parseExternalStorageRuntimeConfiguration({
        environment: {
          ...externalEnvironment(),
          ARTIFACT_SERVER_DATABASE_AUTH: "rds-iam",
          ...environment,
        },
        hostname: "127.0.0.1",
        port: "8787",
      }),
    ));
    expect(failure).toMatchObject({field, reason: expect.any(String)});
    expect(failure.message).not.toContain("hunter2-secret");
  });

  test("an RDS host names its own region, whatever AWS region the process runs in", async () => {
    const configuration = await parseRuntime({
      ARTIFACT_SERVER_DATABASE_AUTH: "rds-iam",
      ARTIFACT_SERVER_DATABASE_URL: iamUrl,
      AWS_DEFAULT_REGION: "eu-west-1",
      AWS_REGION: "ap-south-1",
    });
    expect(configuration.databaseAuthentication)
      .toEqual({kind: "rds-iam", region: "us-east-1"});
  });

  test("a custom DNS name takes the region from AWS_REGION, then AWS_DEFAULT_REGION", async () => {
    const customUrl =
      "postgres://artifact_server_app@db.internal.example/artifactserver?sslmode=verify-full";
    const environment = {
      ARTIFACT_SERVER_DATABASE_AUTH: "rds-iam",
      ARTIFACT_SERVER_DATABASE_URL: customUrl,
    };
    expect((await parseRuntime({...environment, AWS_REGION: "eu-central-1"}))
      .databaseAuthentication).toEqual({kind: "rds-iam", region: "eu-central-1"});
    expect((await parseRuntime({...environment, AWS_DEFAULT_REGION: "us-west-2"}))
      .databaseAuthentication).toEqual({kind: "rds-iam", region: "us-west-2"});
    expect((await parseRuntime({
      ...environment,
      AWS_DEFAULT_REGION: "us-west-2",
      AWS_REGION: "eu-central-1",
    })).databaseAuthentication).toEqual({kind: "rds-iam", region: "eu-central-1"});

    const missing = await Effect.runPromise(Effect.flip(
      parseExternalStorageRuntimeConfiguration({
        environment: {...externalEnvironment(), ...environment},
        hostname: "127.0.0.1",
        port: "8787",
      }),
    ));
    expect(missing).toMatchObject({field: "AWS_REGION", reason: "missing_value"});
    const invalid = await Effect.runPromise(Effect.flip(
      parseExternalStorageRuntimeConfiguration({
        environment: {
          ...externalEnvironment(),
          ...environment,
          AWS_REGION: "us east 1",
        },
        hostname: "127.0.0.1",
        port: "8787",
      }),
    ));
    expect(invalid).toMatchObject({field: "AWS_REGION", reason: "invalid_value"});
  });

  test.each([
    ["mydb.abc123.us-east-1.rds.amazonaws.com", "us-east-1"],
    ["MYDB.ABC123.US-EAST-1.RDS.AMAZONAWS.COM", "us-east-1"],
    ["cluster-abc.cluster-def456.eu-west-2.rds.amazonaws.com", "eu-west-2"],
    ["cluster-ro-abc.cluster-def456.ap-southeast-2.rds.amazonaws.com", "ap-southeast-2"],
    ["myproxy.proxy-abc123.us-west-2.rds.amazonaws.com", "us-west-2"],
    ["mydb.abc123.us-gov-west-1.rds.amazonaws.com", "us-gov-west-1"],
    ["mydb.abc123.rds.cn-north-1.amazonaws.com.cn", "cn-north-1"],
    ["db.internal.example", null],
    ["rds.amazonaws.com", null],
    ["us-east-1.rds.amazonaws.com", null],
    ["mydb.abc123.us-east-1.rds.amazonaws.com.evil.example", null],
    ["mydb.abc123.not-a-region.rds.amazonaws.com", null],
    ["localhost", null],
  ])("regionFromRdsHostname(%s) is %s", (hostname, region) => {
    expect(regionFromRdsHostname(hostname)).toBe(region);
  });

  test("an unknown authentication mode is refused instead of ignored", async () => {
    const unknownMode = await Effect.runPromise(Effect.flip(
      parseExternalStorageRuntimeConfiguration({
        environment: {
          ...externalEnvironment(),
          ARTIFACT_SERVER_DATABASE_AUTH: "kerberos",
        },
        hostname: "127.0.0.1",
        port: "8787",
      }),
    ));
    expect(unknownMode).toMatchObject({
      field: "ARTIFACT_SERVER_DATABASE_AUTH",
      reason: "invalid_value",
    });
  });

  test("the signer produces a 15 minute IAM token for the configured host, port, user, and region without a network call", async () => {
    // Run against static credentials only, whatever AWS profile the machine has.
    const ambient = [
      "AWS_ACCESS_KEY_ID",
      "AWS_CONFIG_FILE",
      "AWS_DEFAULT_PROFILE",
      "AWS_PROFILE",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_SHARED_CREDENTIALS_FILE",
    ] as const;
    const previous = new Map(ambient.map((name) => [name, process.env[name]]));
    for (const name of ambient) delete process.env[name];
    process.env["AWS_ACCESS_KEY_ID"] = "AKIDEXAMPLETESTONLY";
    process.env["AWS_SECRET_ACCESS_KEY"] = "test-only-secret-access-key";
    try {
      const token = await createRdsIamTokenGenerator({
        hostname: rdsHost,
        port: 5432,
        region: "us-east-1",
        username: "artifact_server_app",
      })();
      const url = new URL(`https://${token}`);
      expect(url.host).toBe(`${rdsHost}:5432`);
      expect(url.searchParams.get("Action")).toBe("connect");
      expect(url.searchParams.get("DBUser")).toBe("artifact_server_app");
      expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
      expect(url.searchParams.get("X-Amz-Credential")).toMatch(
        /^AKIDEXAMPLETESTONLY\/\d{8}\/us-east-1\/rds-db\/aws4_request$/u,
      );
      expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/u);
      expect(token).not.toContain("test-only-secret-access-key");
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

function parseRuntime(overrides: NodeJS.ProcessEnv) {
  return Effect.runPromise(parseExternalStorageRuntimeConfiguration({
    environment: {...externalEnvironment(), ...overrides},
    hostname: "127.0.0.1",
    port: "8787",
  }));
}

function externalEnvironment(): NodeJS.ProcessEnv {
  return {
    ARTIFACT_SERVER_API_TOKEN:
      `as_key_key_00000000-0000-4000-8000-000000000000_${"a".repeat(40)}`,
    ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL: "admin@example.test",
    ARTIFACT_SERVER_CONTENT_DOMAIN: "content.example.net",
    ARTIFACT_SERVER_DATABASE_URL: "postgres://user:secret@localhost/artifacts",
    ARTIFACT_SERVER_INSTALLATION_ID: "test-installation",
    ARTIFACT_SERVER_ORIGIN: "https://artifacts.example.com",
    ARTIFACT_SERVER_S3_ACCESS_KEY_ID: "access-key",
    ARTIFACT_SERVER_S3_BUCKET: "artifact-test-bucket",
    ARTIFACT_SERVER_S3_REGION: "us-east-1",
    ARTIFACT_SERVER_S3_SECRET_ACCESS_KEY: "secret-access-key",
  };
}
