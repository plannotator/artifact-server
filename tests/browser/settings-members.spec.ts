import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";

import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

test("ADM-003-B ADM-003-F: admitted identities stay distinct, searchable and editable on a narrow screen", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server} = fixture;
  try {
    await page.setViewportSize({width: 320, height: 600});
    await page.goto(`${server.baseUrl}/review/settings/members`);
    await page.getByRole("button", {name: "Use light theme"}).tap();
    const viewer = page.getByRole("row").filter({hasText: "Local administrator"});
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("combobox")).toHaveCount(0);
    await expect(viewer.getByRole("button", {name: "Deactivate"})).toHaveCount(0);
    const admit = page.getByRole("button", {name: "Admit member"});
    const dialog = page.getByRole("dialog");
    const name = dialog.getByLabel("Display name");
    const email = dialog.getByLabel("Email");
    const role = dialog.getByLabel("Role");
    const submit = dialog.getByRole("button", {name: "Admit member"});
    const address = "marsh@example.test";
    const administrator = "surveys@example.test";
    const longName = `Mara ${"地図".repeat(60)}`;
    const row = page.getByRole("row").filter({hasText: address});
    const other = page.getByRole("row").filter({hasText: administrator});
    const search = page.getByRole("searchbox", {name: "Search members"});
    await search.fill("No such person");
    await expect(page.getByRole("heading", {name: "No matching members"})).toBeVisible();
    await admit.tap();
    await expect(dialog).toContainText("every project on this installation");
    await expect(dialog).toContainText("No email will be sent");
    await expect(submit).toBeDisabled();
    await name.fill(longName);
    await email.fill(address);
    await email.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(search).toHaveValue("");
    await expect(row).toHaveCount(1);
    await expect(row.getByRole("status")).toContainText("as a member.");
    await expect(row).toBeInViewport();
    await expect.poll(() => row.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await admit.tap();
    await name.fill("Mara");
    await email.fill(address);
    await role.selectOption("administrator");
    await expect(dialog).toContainText("API keys and public links");
    await submit.click();
    const conflict = dialog.getByRole("alert");
    await expect(conflict).toBeFocused();
    await expect(conflict).toContainText(/already admitted/u);
    await expect(name).toHaveValue("Mara");
    await expect(email).toHaveValue(address);
    await expect(role).toHaveValue("administrator");
    const checks = await new AxeBuilder({page}).include("[role=dialog]").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(checks.violations).toEqual([]);
    await email.fill(administrator);
    await submit.tap();
    await expect(dialog).toBeHidden();
    await expect(other.getByRole("status")).toHaveText("Admitted Mara as an administrator.");
    await expect(page.getByRole("row").filter({hasText: "Mara"})).toHaveCount(2);

    const roster = await new AxeBuilder({page}).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(roster.violations).toEqual([]);
    await search.fill("MARSH@");
    await expect(other).toHaveCount(0);
    await expect(row).toBeVisible();
    const memberRole = row.getByRole("combobox");
    await memberRole.selectOption("administrator");
    await expect(dialog).toContainText(address);
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(memberRole).toHaveValue("member");
    await memberRole.selectOption("administrator");
    await dialog.getByRole("button", {name: "Change role"}).click();
    await expect(memberRole).toHaveValue("administrator");
    await row.getByRole("button", {name: "Rename"}).tap();
    await name.fill("Mara West");
    await dialog.getByRole("button", {name: "Rename member"}).tap();
    await expect(row).toContainText("Mara West");
    await row.getByRole("button", {name: "Deactivate"}).tap();
    await expect(dialog).toContainText("Mara West");
    await expect(dialog).toContainText(address);
    await expect(dialog).toContainText("all projects");
    await page.keyboard.press("Escape");
    await expect(row.getByText("active", {exact: true})).toBeVisible();
    await row.getByRole("button", {name: "Deactivate"}).tap();
    await dialog.getByRole("button", {name: "Deactivate member"}).tap();
    await expect(row.getByText("inactive", {exact: true})).toBeVisible();
    await page.reload();
    await search.fill("west");
    await expect(row).toContainText(address);
    await expect(memberRole).toHaveCount(0);
    await row.getByRole("button", {name: "Activate", exact: true}).tap();
    await dialog.getByRole("button", {name: "Activate member"}).tap();
    await expect(memberRole).toHaveValue("administrator");
    await expect(row.getByText("active", {exact: true})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-006-F: membership controls wait for the roster and a failed rename can be retried in place", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server} = fixture;
  try {
    const admit = page.getByRole("button", {name: "Admit member"});
    await page.route("**/api/v1/members", (route) =>
      route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Roster unavailable"}}}), {times: 1});
    await page.goto(`${server.baseUrl}/review/settings/members`);
    await expect(page.getByText("Roster unavailable")).toBeVisible();
    await expect(admit).toHaveCount(0);
    await page.getByRole("button", {name: "Try again"}).click();
    await expect(admit).toBeEnabled();
    const row = page.getByRole("row").filter({hasText: "Local administrator"});
    await row.getByRole("button", {name: "Rename"}).click();
    const dialog = page.getByRole("dialog");
    const field = dialog.getByRole("textbox", {name: "Display name"});
    const save = dialog.getByRole("button", {name: "Rename member"});
    await expect(save).toBeDisabled();
    await field.fill("Dana");
    await page.route("**/api/v1/members/*", (route) =>
      route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Member update unavailable"}}}), {times: 1});
    await save.click();
    await expect(dialog.getByRole("alert")).toHaveText("Member update unavailable");
    await expect(field).toHaveValue("Dana");
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("row").filter({hasText: "Dana"})).toHaveCount(1);
    await page.reload();
    await expect(page.getByRole("row").filter({hasText: "Dana"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});
