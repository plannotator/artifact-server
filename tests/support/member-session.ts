import {createHash, randomBytes} from "node:crypto";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import type {TestInstallation} from "./runtime-harness.js";

/** One member's browser session cookies, as the application issues them. */
export interface MemberSessionCookies {
  readonly csrf: string;
  readonly header: string;
  readonly session: string;
}

/**
 * Sign a member in the way another replica would: write one application
 * session straight into the installation database and return its cookies.
 * The server still authenticates it through its normal session lookup.
 */
export function insertMemberSession(
  installation: TestInstallation,
  memberId: string,
): MemberSessionCookies {
  const session = randomBytes(32).toString("base64url");
  const csrf = randomBytes(32).toString("base64url");
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
  );
  try {
    database.prepare(`
      INSERT INTO application_sessions (
        id, installation_id, member_id, token_digest, csrf_digest,
        created_at, expires_at, revoked_at
      )
      SELECT ?, installation_id, id, ?, ?, ?, ?, NULL
      FROM installation_members WHERE id = ?
    `).run(
      `session_${randomBytes(8).toString("hex")}`,
      digestSecret(session),
      digestSecret(csrf),
      "2026-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
      memberId,
    );
  } finally {
    database.close();
  }
  return {
    csrf,
    header: `artifact_session=${session}; artifact_csrf=${csrf}`,
    session,
  };
}

/** Change a member's status directly in storage, as another replica would. */
export function setMemberStatusInStorage(
  installation: TestInstallation,
  memberId: string,
  status: "active" | "inactive",
): void {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
  );
  try {
    database
      .prepare("UPDATE installation_members SET status = ? WHERE id = ?")
      .run(status, memberId);
  } finally {
    database.close();
  }
}

function digestSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
