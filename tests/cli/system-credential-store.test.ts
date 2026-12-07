import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import {chmod, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {promisify} from "node:util";

import {Effect, Redacted} from "effect";
import {describe, expect, test} from "vitest";

import {createSystemCredentialStore} from "../../src/cli/system-credential-store.js";

const execFileAsync = promisify(execFile);
const security = "/usr/bin/security";
const credentialService = "artifactserver.com/cli";

describe("operating-system CLI credential stores", () => {
  test.runIf(process.platform === "darwin")(
    "CLI-001-F CLI-002-F: the macOS Keychain keeps exactly the written credential without a terminal prompt",
    async () => {
      await withTemporaryKeychain(async (keychain) => {
        const store = createSystemCredentialStore({
          environment: environmentWithoutHelper(),
          macOsKeychain: keychain,
          platform: "darwin",
        });
        const account = randomUUID();
        const first = JSON.stringify({
          apiKey: `as_key_${"k".repeat(40)} "quoted" \\back\\slash 'single' $HOME`,
          kind: "api_key",
          schemaVersion: 1,
        });
        const second = JSON.stringify({
          apiKey: `as_key_${"r".repeat(48)}`,
          kind: "api_key",
          schemaVersion: 1,
        });

        await Effect.runPromise(store.write(account, Redacted.make(first)));
        expect(await keychainSecret(keychain, account)).toBe(first);

        await Effect.runPromise(store.write(account, Redacted.make(second)));
        expect(await keychainSecret(keychain, account)).toBe(second);
        expect(Redacted.value(await Effect.runPromise(store.read(account))))
          .toBe(second);

        expect(await Effect.runPromise(store.delete(account))).toBe(true);
        expect(await Effect.runPromise(store.read(account).pipe(Effect.flip)))
          .toMatchObject({reason: "credential_missing"});
      });
    },
    30_000,
  );

  test.runIf(process.platform === "darwin")(
    "CLI-002-F: the macOS Keychain refuses a credential too long for one security command instead of truncating it",
    async () => {
      await withTemporaryKeychain(async (keychain) => {
        const store = createSystemCredentialStore({
          environment: environmentWithoutHelper(),
          macOsKeychain: keychain,
          platform: "darwin",
        });
        const account = randomUUID();
        // The overflow of an oversized `security -i` line would run as its own
        // command, so the tail here names a command that must never execute.
        const oversized = `${"x".repeat(4_100)}" delete-keychain "${keychain}`;

        const failure = await Effect.runPromise(
          store.write(account, Redacted.make(oversized)).pipe(Effect.flip),
        );

        expect(failure).toMatchObject({
          operation: "write",
          reason: "operation_failed",
        });
        expect(String(failure)).not.toContain(oversized);
        expect(await Effect.runPromise(store.read(account).pipe(Effect.flip)))
          .toMatchObject({reason: "credential_missing"});
      });
    },
    30_000,
  );

  test("CLI-002-F: a credential store that does not keep the written secret fails the write", async () => {
    const temporaryDirectory = await mkdtemp(
      path.join(tmpdir(), "artifact-server-credential-store-"),
    );
    try {
      const statePath = path.join(temporaryDirectory, "state.json");
      const helper = path.join(temporaryDirectory, "lossy-helper.mjs");
      await writeLossyCredentialHelper(helper);
      const store = createSystemCredentialStore({
        environment: {
          ...process.env,
          ARTIFACT_SERVER_CREDENTIAL_HELPER: helper,
          CREDENTIAL_HELPER_STATE: statePath,
        },
      });
      const secret = JSON.stringify({
        apiKey: `as_key_${"z".repeat(40)}`,
        kind: "api_key",
        schemaVersion: 1,
      });

      const lost = await Effect.runPromise(
        store.write(randomUUID(), Redacted.make(secret)).pipe(Effect.flip),
      );
      expect(lost).toMatchObject({operation: "write", reason: "operation_failed"});
      expect(lost.message).toContain("did not keep the credential");
      expect(lost.message).not.toContain(secret);

      const emptyAccount = randomUUID();
      const empty = await Effect.runPromise(
        store.write(emptyAccount, Redacted.make("")).pipe(Effect.flip),
      );
      expect(empty).toMatchObject({operation: "write", reason: "operation_failed"});
      expect(await readFile(statePath, "utf8")).not.toContain(emptyAccount);
    } finally {
      await rm(temporaryDirectory, {force: true, recursive: true});
    }
  });
});

function environmentWithoutHelper(): NodeJS.ProcessEnv {
  const environment = {...process.env};
  delete environment["ARTIFACT_SERVER_CREDENTIAL_HELPER"];
  return environment;
}

async function withTemporaryKeychain(
  run: (keychain: string) => Promise<void>,
): Promise<void> {
  const temporaryDirectory = await mkdtemp(
    path.join(tmpdir(), "artifact-server-keychain-"),
  );
  const keychain = path.join(temporaryDirectory, "test.keychain-db");
  const password = randomUUID();
  await execFileAsync(security, ["create-keychain", "-p", password, keychain]);
  try {
    await execFileAsync(security, ["unlock-keychain", "-p", password, keychain]);
    await run(keychain);
  } finally {
    await execFileAsync(security, ["delete-keychain", keychain]).catch(() => undefined);
    await rm(temporaryDirectory, {force: true, recursive: true});
  }
}

async function keychainSecret(
  keychain: string,
  account: string,
): Promise<string> {
  const {stdout} = await execFileAsync(security, [
    "find-generic-password",
    "-a",
    account,
    "-s",
    credentialService,
    "-w",
    keychain,
  ]);
  return stdout.replace(/\n$/u, "");
}

/** A helper that reports success for every write but keeps an empty secret. */
async function writeLossyCredentialHelper(helper: string): Promise<void> {
  await writeFile(helper, `#!/usr/bin/env node
import {existsSync, readFileSync, writeFileSync} from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const statePath = process.env.CREDENTIAL_HELPER_STATE;
if (statePath === undefined) process.exit(3);
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : {};
const operation = process.argv[2];
if (operation === "read") {
  if (!(input.account in state)) process.exit(2);
  process.stdout.write(state[input.account]);
} else if (operation === "write") {
  state[input.account] = "";
  writeFileSync(statePath, JSON.stringify(state));
} else if (operation === "delete") {
  if (!(input.account in state)) process.exit(2);
  delete state[input.account];
  writeFileSync(statePath, JSON.stringify(state));
} else {
  process.exit(3);
}
`, {mode: 0o700});
  await chmod(helper, 0o700);
}
