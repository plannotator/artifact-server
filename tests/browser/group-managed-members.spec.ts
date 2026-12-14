import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";

import {
  createTestInstallation,
  removeTestInstallation,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";
import {localLogin} from "./browser-fixture.js";

test.describe("members managed by identity provider groups", () => {
  test("AUTH-043: Settings says the groups decide, offers no admission, role, or reactivation, and keeps deactivation", async ({browser}) => {
    const installation = await createTestInstallation();
    const server = await startTestServer(installation, {
      groupRolePolicy: {
        administratorGroups: ["artifact-admins"],
        memberGroups: ["artifact-users"],
      },
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await localLogin({context, installation, page, server});
      insertMember(installation, "grace", "active");
      insertMember(installation, "hedy", "inactive");

      await page.goto(`${server.baseUrl}/review/settings/members`);
      await expect(page.getByRole("heading", {exact: true, name: "Members"}))
        .toBeVisible();
      await expect(page.getByText(
        "Your identity provider's groups decide who is a member and each member's role.",
        {exact: false},
      )).toBeVisible();
      await expect(page.getByRole("button", {name: "Admit member"})).toHaveCount(0);

      const grace = page.getByRole("row").filter({hasText: "grace@example.test"});
      await expect(grace.getByRole("combobox")).toHaveCount(0);
      await expect(grace.getByText("member", {exact: true})).toBeVisible();
      const hedy = page.getByRole("row").filter({hasText: "hedy@example.test"});
      await expect(hedy.getByRole("button", {name: "Activate"})).toHaveCount(0);
      await expect(hedy.getByText("Returns at sign-in if their groups admit them"))
        .toBeVisible();

      await grace.getByRole("button", {name: "Deactivate"}).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(
        "If their identity provider groups still admit them, their next sign-in restores access",
      );
      const accessibility = await new AxeBuilder({page}).include("[role=dialog]").analyze();
      expect(accessibility.violations).toEqual([]);
      await dialog.getByRole("button", {name: "Deactivate member"}).click();
      await expect(dialog).toBeHidden();
      await expect(grace.getByText("Returns at sign-in if their groups admit them"))
        .toBeVisible();
    } finally {
      await context.close();
      await server.stop();
      await removeTestInstallation(installation);
    }
  });
});

/** Write one member straight into storage, as an earlier sign-in would. */
function insertMember(
  installation: TestInstallation,
  name: string,
  status: "active" | "inactive",
): void {
  const database = new DatabaseSync(
    path.join(installation.dataDirectory, "artifact-server.db"),
  );
  try {
    database.prepare(`
      INSERT INTO installation_members (
        id, installation_id, email, display_name, role, status,
        created_at, updated_at
      )
      SELECT ?, installation_id, ?, ?, 'member', ?, ?, ?
      FROM installation_members LIMIT 1
    `).run(
      `member-${name}`,
      `${name}@example.test`,
      name,
      status,
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    );
  } finally {
    database.close();
  }
}
