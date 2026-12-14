import {AxeBuilder} from "@axe-core/playwright";
import {expect, test, type BrowserContext, type Page} from "@playwright/test";

import {insertMemberSession} from "../support/member-session.js";
import {publishVersion} from "../support/publishing.js";
import {RestrictedAccessClient} from "../support/restricted-access.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
  type BrowserFixture,
} from "./browser-fixture.js";

test.describe("Review owner controls", () => {
  test("VIS-006-B: the owner is offered Only me, and an administrator restricts another member's artifact and hands it over from Details", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const client = await RestrictedAccessClient.start(fixture.server, fixture.installation);
      const ada = await client.member("Ada", "ada@example.test");
      const grace = await client.member("Grace", "grace@example.test");
      const {artifact} = await client.publish(ada, fixture.installation, "Ada's draft", "account_required");
      const page = fixture.page;

      // The owner restricts with the option worded for them.
      await signInMember(fixture, requiredMemberId(ada.memberId));
      await openArtifact(fixture, artifact.id);
      await page.getByRole("tab", {name: "Details"}).click();
      await expect(ownerRow(page).getByText("You", {exact: true})).toBeVisible();
      await expect(ownerRow(page).getByRole("button", {name: "Change"})).toHaveCount(0);
      const ownerShare = await openAccess(page);
      await expect(ownerShare.getByRole("radio")).toHaveCount(3);
      await expect(ownerShare.getByRole("radio", {name: /^Only me/u})).toBeVisible();
      await page.keyboard.press("Escape");

      // An administrator restricts someone else's artifact and hands it over.
      await fixture.context.clearCookies();
      await localLogin(fixture);
      await openArtifact(fixture, artifact.id);
      await page.getByRole("tab", {name: "Details"}).click();
      await expect(ownerRow(page).getByText("Ada", {exact: true})).toBeVisible();
      const share = await openAccess(page);
      await expect(share.getByRole("radio", {name: /^Only me/u})).toHaveCount(0);
      await share.getByRole("radio", {name: /^Only the owner/u}).check();
      await share.getByRole("button", {name: "Save"}).click();
      await expect(share.getByRole("button", {name: "Manage access"})).toBeVisible();
      await share.getByRole("button", {name: "Close Share"}).click();
      await expect(accessRow(page).getByText("restricted", {exact: true})).toBeVisible();

      await ownerRow(page).getByRole("button", {name: "Change"}).click();
      const dialog = page.getByRole("dialog", {name: "Change owner"});
      await expect(dialog.getByText(/only the new owner and administrators will see it/u)).toBeVisible();
      const newOwner = dialog.getByRole("combobox", {name: "New owner"});
      await expect(newOwner.getByRole("option", {name: /^Ada/u})).toHaveCount(0);
      await newOwner.selectOption({label: "Grace · grace@example.test"});
      const accessibility = await new AxeBuilder({page})
        .include(".as-confirm-dialog")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);
      await dialog.getByRole("button", {name: "Change owner"}).click();
      await expect(dialog).toHaveCount(0);
      await expect(ownerRow(page).getByText("Grace", {exact: true})).toBeVisible();

      // The server recorded the handover: the new owner sees it, Ada does not.
      expect((await client.read(grace, artifact.id)).ownerPrincipalId).toBe(grace.memberId);
      expect((await client.api(ada, "GET", `/api/v1/artifacts/${artifact.id}`)).status).toBe(404);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("VIS-006-F: a member who does not own an artifact gets no restricted option or handover, and refusals read plainly", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const client = await RestrictedAccessClient.start(fixture.server, fixture.installation);
      const ada = await client.member("Ada", "ada@example.test");
      const grace = await client.member("Grace", "grace@example.test");
      const lin = await client.member("Lin", "lin@example.test");
      const {artifact} = await client.publish(ada, fixture.installation, "Shared notes", "account_required");
      const page = fixture.page;

      // Grace manages the artifact but does not own it.
      await signInMember(fixture, requiredMemberId(grace.memberId));
      await openArtifact(fixture, artifact.id);
      const share = await openAccess(page);
      const options = share.getByRole("radio");
      await expect(options).toHaveCount(2);
      await expect(share.getByRole("radio", {name: /^Only (?:me|the owner)/u})).toHaveCount(0);
      await expect(share.getByText(/Only (?:me|the owner)/u)).toHaveCount(0);
      // The first remaining option starts where the list starts: no gap.
      const fieldset = share.locator("fieldset");
      const firstOption = share.locator(".as-share-access-option").first();
      await expect(firstOption).toContainText("Signed-in members");
      const fieldsetTop = (await fieldset.boundingBox())?.y;
      expect(fieldsetTop).toBeDefined();
      expect((await firstOption.boundingBox())?.y).toBe(fieldsetTop);
      await page.keyboard.press("Escape");
      await page.getByRole("tab", {name: "Details"}).click();
      await expect(ownerRow(page).getByText("Another member", {exact: true})).toBeVisible();
      await expect(ownerRow(page).getByRole("button", {name: "Change"})).toHaveCount(0);

      // An administrator's choice is refused when Grace stops being active.
      await fixture.context.clearCookies();
      await localLogin(fixture);
      await openArtifact(fixture, artifact.id);
      await page.getByRole("tab", {name: "Details"}).click();
      await expect(ownerRow(page).getByText("Ada", {exact: true})).toBeVisible();
      await ownerRow(page).getByRole("button", {name: "Change"}).click();
      const dialog = page.getByRole("dialog", {name: "Change owner"});
      const newOwner = dialog.getByRole("combobox", {name: "New owner"});
      await newOwner.selectOption({label: "Grace · grace@example.test"});
      const deactivated = await client.api(
        client.administrator,
        "POST",
        `/api/v1/members/${requiredMemberId(grace.memberId)}/deactivate`,
      );
      expect(deactivated.status).toBe(200);
      await dialog.getByRole("button", {name: "Change owner"}).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "That person is no longer an active member, so they cannot own this artifact. Choose another member.",
      );
      await expect(newOwner.getByRole("option", {name: /^Grace/u})).toHaveCount(0);
      await expect(dialog.getByRole("button", {name: "Change owner"})).toBeDisabled();
      expect((await client.read(client.administrator, artifact.id)).ownerPrincipalId)
        .toBe(ada.memberId);

      // A new version lands before the administrator confirms.
      await newOwner.selectOption({label: "Lin · lin@example.test"});
      await publishVersion(fixture.server, {...fixture.installation, apiToken: ada.token}, {
        artifactId: artifact.id,
        content: "<!doctype html><title>Shared notes</title><p>Version two</p>",
        expectedCurrentVersionId: artifact.currentVersionId,
        idempotencyKey: "vis-006-second-version",
      });
      await dialog.getByRole("button", {name: "Change owner"}).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "This artifact changed while you were choosing. Review the latest version and try again.",
      );
      expect((await client.read(client.administrator, artifact.id)).ownerPrincipalId)
        .toBe(ada.memberId);

      // The retry goes through against the reloaded version.
      await newOwner.selectOption({label: "Lin · lin@example.test"});
      await dialog.getByRole("button", {name: "Change owner"}).click();
      await expect(dialog).toHaveCount(0);
      await expect(ownerRow(page).getByText("Lin", {exact: true})).toBeVisible();
      await expect(page.getByRole("tab", {name: "History 2", exact: true})).toBeVisible();
      await expect(page.getByRole("tabpanel", {name: "Details"}).getByText("Past version · current is v2")).toBeVisible();
      expect((await client.read(lin, artifact.id)).ownerPrincipalId).toBe(lin.memberId);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});

function requiredMemberId(memberId: string | null): string {
  if (memberId === null) throw new Error("The actor is not a member.");
  return memberId;
}

async function signInMember(fixture: BrowserFixture, memberId: string): Promise<void> {
  await useMemberSession(fixture.context, fixture.server.baseUrl, insertMemberSession(
    fixture.installation,
    memberId,
  ));
}

async function useMemberSession(
  context: BrowserContext,
  baseUrl: string,
  cookies: {readonly csrf: string; readonly session: string},
): Promise<void> {
  await context.addCookies([
    {httpOnly: true, name: "artifact_session", sameSite: "Lax", url: baseUrl, value: cookies.session},
    {httpOnly: false, name: "artifact_csrf", sameSite: "Lax", url: baseUrl, value: cookies.csrf},
  ]);
}

async function openArtifact(fixture: BrowserFixture, artifactId: string): Promise<void> {
  await fixture.page.goto(`${fixture.server.baseUrl}/review?${new URLSearchParams({
    artifact: artifactId,
    project: "prj_default",
  })}`);
  await expect(fixture.page.getByRole("button", {exact: true, name: "Share"})).toBeEnabled();
}

async function openAccess(page: Page) {
  await page.getByRole("button", {exact: true, name: "Share"}).click();
  const share = page.locator(".as-share-popover[data-open]");
  await share.getByRole("button", {name: "Manage access"}).click();
  await expect(share.getByRole("heading", {name: "Artifact access"})).toBeVisible();
  return share;
}

function ownerRow(page: Page) {
  return page.locator(".as-inspector-row").filter({hasText: "owner"});
}

function accessRow(page: Page) {
  return page.locator(".as-inspector-row").filter({hasText: "access"});
}
