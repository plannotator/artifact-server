import {expect, test} from "@playwright/test";
import {z} from "zod";

import {RestrictedAccessClient} from "../support/restricted-access.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

test("VIS-002-B VIS-002-F ADM-005-F: an older Public links confirmation cannot widen access to a restricted release", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, context, server, installation} = fixture;
  try {
    const client = await RestrictedAccessClient.start(server, installation);
    const owner = await client.member("Avery", "avery@example.test");
    const other = await client.member("Marsh", "marsh@example.test");
    const {artifact} = await client.publish(owner, installation, "Dune report", "public_link");
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    const row = page.getByRole("row").filter({hasText: artifact.name});
    await row.getByRole("checkbox", {name: `Select ${artifact.name}`}).check();
    const address = await row.getByRole("link", {name: "Review Dune report"}).getAttribute("href");
    if (address === null) throw new Error("Missing Review link.");
    await row.getByRole("button", {name: "Make private"}).tap();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("Version 1");

    const editor = await context.newPage();
    await editor.setViewportSize({width: 320, height: 640});
    await editor.goto(new URL(address, server.baseUrl).href);
    await editor.getByRole("button", {name: "Share", exact: true}).tap();
    const share = editor.getByRole("dialog", {name: "Share artifact"});
    await share.getByRole("button", {name: "Manage access"}).tap();
    await expect(share.getByRole("radio")).toHaveCount(3);
    await expect(share.getByRole("radio", {name: /Only me/u})).toHaveCount(0);
    await share.getByRole("radio", {name: /^Only the owner/u}).check();
    await share.getByRole("button", {name: "Save access for v1"}).tap();
    await expect(share).toContainText("Restricted files");
    await expect(share).toContainText("Only the owner and installation administrators can open this discussion.");
    await share.getByRole("button", {name: "Review with an agent"}).tap();
    await expect(share.getByRole("textbox", {name: "Review prompt"})).toHaveValue(/Service keys cannot read it/u);
    await expect(share).toBeInViewport();
    expect((await client.read(owner, artifact.id)).accessSetting).toBe("restricted");
    expect(await client.listedNames(other)).not.toContain(artifact.name);

    await confirm.getByRole("button", {name: "Make private"}).tap();
    await expect(confirm).toBeHidden();
    expect((await client.read(owner, artifact.id)).accessSetting).toBe("restricted");
    expect(await client.listedNames(other)).not.toContain(artifact.name);
    await expect(page.getByText("1 link was not changed")).toBeVisible();
    await expect(page.getByRole("region", {name: "Bulk selection"})).toContainText("0 selected");
    await page.getByRole("button", {name: "Retry failed"}).tap();
    await expect(page.getByRole("heading", {name: "No public links"})).toBeVisible();
    await expect(page.getByText("1 link was already private.")).toBeVisible();
    await expect(confirm).toHaveCount(0);
    expect((await client.read(owner, artifact.id)).accessSetting).toBe("restricted");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("VIS-002-B AUTH-004-F: the owner sees Only me and a stale Share cannot replace that choice", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, context, server, installation} = fixture;
  try {
    const client = await RestrictedAccessClient.start(server, installation);
    const other = await client.member("Sam", "sam@example.test");
    const {artifact} = await client.publish(other, installation, "Private notes", "account_required");
    await localLogin(fixture);
    const {principal} = z.object({principal: z.object({id: z.string()})}).parse(
      await (await page.request.get(`${server.baseUrl}/api/v1/session`)).json(),
    );
    const reassign = await client.api(client.administrator, "PUT", `/api/v1/artifacts/${artifact.id}/owner`, {
      expectedCurrentVersionId: artifact.currentVersionId,
      ownerPrincipalId: principal.id,
    });
    expect(reassign.status).toBe(200);
    const address = `${server.baseUrl}/review?project=${artifact.projectId}&artifact=${artifact.id}&version=${artifact.currentVersionId}`;
    const later = await context.newPage();
    await Promise.all([page, later].map(async (tab) => {
      await tab.goto(address);
      await tab.getByRole("button", {name: "Share", exact: true}).click();
      await tab.getByRole("button", {name: "Manage access"}).click();
      await expect(tab.getByRole("radio", {name: /Signed-in members/u})).toBeChecked();
    }));
    await page.getByRole("radio", {name: /Public link/u}).check();
    await later.getByRole("radio", {name: /Only me/u}).check();
    await later.getByRole("button", {name: "Save access for v1"}).click();
    await expect(later.getByRole("dialog")).toContainText("Restricted files");
    await page.getByRole("button", {name: "Save access for v1"}).click();
    await expect(page.getByRole("alert")).toContainText("choose access again");
    await expect(page.getByRole("radio", {name: /Only me/u})).toBeChecked();
    await expect(page.getByRole("button", {name: "Save access for v1"})).toBeDisabled();
    expect((await client.read(client.administrator, artifact.id)).accessSetting).toBe("restricted");
    expect(await client.listedNames(other)).not.toContain(artifact.name);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
