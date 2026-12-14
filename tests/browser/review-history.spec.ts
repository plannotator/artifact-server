import {expect, test} from "@playwright/test";

import {ApiClient, issueApiKey, signInAdministrator} from "../support/agent-dispatch.js";
import {publishNew} from "../support/publishing.js";
import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

function workspace(link: string): string {
  const url = new URL(link);
  url.searchParams.delete("view");
  return url.href;
}

test("DIF-003-B ADM-007-B: renamed files open on the indicated side, and identical releases have no changed files", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const entry = htmlFile("index.html", "Guide");
    const file = htmlFile("morning/第 1 版.html", "Same notes");
    const moved = {...file, path: "evening/édition 1.html"};
    const first = await publishFiles(fixture, [entry, file]);
    const second = await publishFiles(fixture, [entry, moved], {previous: first});
    const third = await publishFiles(fixture, [entry, moved], {previous: second});
    await page.goto(workspace(first.links.review));
    await page.getByRole("tab", {name: "History"}).click();
    const panel = page.getByRole("tabpanel", {name: "History"});
    const from = panel.getByRole("combobox", {name: "From"});
    const to = panel.getByRole("combobox", {name: "To"});
    const compare = panel.getByRole("button", {name: "Compare", exact: true});
    await from.selectOption(first.version.id);
    await to.selectOption(second.version.id);
    await compare.click();
    await expect(panel.getByText("1 renamed")).toBeVisible();
    const history = page.getByRole("tab", {name: "History"});
    const openSide = async (side: string, path: string, id: string): Promise<void> => {
      const row = panel.getByRole("button").filter({hasText: side});
      await expect(row).toContainText(path);
      await row.click();
      await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
        .getByRole("heading", {name: "Same notes"})).toBeVisible();
      const location = new URL(page.url());
      expect(location.searchParams.get("path")).toBe(path);
      expect(location.searchParams.get("version")).toBe(id);
      await page.getByRole("tab", {name: "Files"}).click();
      await history.click();
      await expect(from).toHaveValue(first.version.id);
      await expect(to).toHaveValue(second.version.id);
    };
    await openSide("Renamed from", file.path, first.version.id);
    await openSide("Renamed to", moved.path, second.version.id);
    await from.selectOption(second.version.id);
    await expect(compare).toBeDisabled();
    await to.selectOption(third.version.id);
    await compare.click();
    await expect(panel.getByText("These versions have the same files.")).toBeVisible();
    await expect(panel.getByText("2 unchanged")).toBeVisible();
    await expect(panel.getByText("1 renamed")).toHaveCount(0);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-007-B ADM-007-F ART-008-B: narrow History, copyable identifiers and recoverable tag edits preserve the past version", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server, context} = fixture;
  try {
    const first = await publishFiles(fixture, [htmlFile("index.html", "Early")], {
      name: "Observations sur la côte nord · 沿岸の野外調査",
    });
    await publishFiles(fixture, [htmlFile("index.html", "Late")], {previous: first});
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: server.baseUrl});
    const checkTabs = async (width: number): Promise<void> => {
      await page.setViewportSize({width, height: 640});
      await page.goto(workspace(first.links.review));
      await page.getByRole("button", {name: "View history for v1, past version"}).tap();
      const history = page.getByRole("tab", {name: "History"});
      await history.focus();
      const moveTo = async (label: string): Promise<void> => {
        await page.keyboard.press("ArrowRight");
        const tab = page.getByRole("tab", {name: label});
        await expect(tab).toBeFocused();
        await expect(tab).toBeInViewport({ratio: 1});
        await expect(page.getByRole("tabpanel", {name: label})).toBeVisible();
      };
      await moveTo("Details");
      await moveTo("Comments");
      await moveTo("Files");
      await moveTo("History");
      await page.getByRole("button", {name: "Activity"}).tap();
      const published = page.locator("summary").filter({hasText: "Published version"}).first();
      await expect(published).toContainText("Local API token");
      await published.press("Enter");
      const expanded = page.locator("details[open]");
      await expect(expanded.getByText("local-api-token", {exact: true})).toBeVisible();
      await expect(expanded.getByText("Timestamp", {exact: true})).toBeVisible();
      await expect.poll(() => page.getByRole("tabpanel")
        .evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    };
    await checkTabs(352);
    await checkTabs(320);
    await page.getByRole("tab", {name: "Details"}).tap();
    const panel = page.getByRole("tabpanel", {name: "Details"});
    await expect(panel.getByText("Past version · current is v2")).toBeVisible();
    const copy = async (label: string, value: string): Promise<void> => {
      await panel.getByRole("button", {name: `Copy ${label}`}).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
    };
    await copy("version ID", first.version.id);
    await copy("artifact ID", first.artifact.id);
    await copy("project ID", "prj_default");
    const edit = panel.getByRole("button", {name: "Edit tags"});
    await edit.click();
    const tags = panel.getByRole("textbox", {name: "Tags"});
    await tags.fill("discard, me");
    await tags.press("Escape");
    await expect(edit).toBeFocused();
    await edit.click();
    await expect(tags).toHaveValue("");
    await tags.fill("north, estuary");
    await page.route("**/tags?*", (route) => route.fulfill({
      json: {error: {code: "UNAVAILABLE", message: "Could not save these tags."}}, status: 503,
    }), {times: 1});
    await tags.press("Enter");
    await expect(panel.getByRole("alert")).toContainText("Could not save these tags.");
    await expect(tags).toHaveValue("north, estuary");
    await panel.getByRole("button", {name: "Save tags"}).click();
    await expect(panel.getByText("estuary", {exact: true})).toBeVisible();
    await edit.click();
    await tags.fill("other");
    await panel.getByRole("button", {name: "Cancel"}).click();
    await expect(panel.getByText("north", {exact: true})).toBeVisible();
    await panel.getByRole("button", {name: "Delete artifact"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", {name: "Artifact name"}).fill("other");
    await expect(dialog.getByRole("button", {name: "Delete artifact"})).toBeDisabled();
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(panel.getByText("Past version · current is v2")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("version")).toBe(first.version.id);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ART-010-B ADM-007-F: cancel leaves Latest intact, and successful promotion survives a failed history refresh", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const first = await publishFiles(fixture, [htmlFile("index.html", "Early")], {access: "public_link"});
    const second = await publishFiles(fixture, [htmlFile("index.html", "Late")], {previous: first});
    await createThreadOverApi(fixture, {
      artifactId: first.artifact.id, versionId: first.version.id, body: "Keep this discussion",
      idempotencyKey: "history-discussion",
    });
    const latest = async () => (await fetch(first.links.artifact, {redirect: "manual"})).headers.get("location");
    await page.goto(workspace(first.links.review));
    await expect(page.getByText("Keep this discussion")).toBeVisible();
    await page.getByRole("tab", {name: "History"}).click();
    const panel = page.getByRole("tabpanel", {name: "History"});
    const trigger = panel.getByRole("button", {name: "Make current"});
    await trigger.click();
    const confirmation = page.getByRole("dialog", {name: "Make Version 1 current?"});
    await expect(confirmation).toContainText("from Version 2 to Version 1");
    await expect(confirmation).toContainText("Latest link");
    await confirmation.getByRole("button", {name: "Cancel"}).click();
    await expect(trigger).toBeFocused();
    expect(await latest()).toBe(second.links.version);
    await trigger.click();
    await page.route("**/versions?*", (route) => route.fulfill({status: 503}), {times: 1});
    await confirmation.getByRole("button", {name: "Make current"}).click();
    await expect(page.getByText(/release changed, but history/u)).toBeVisible();
    expect(await latest()).toBe(first.links.version);
    await expect(panel.getByRole("button", {name: /^Version 1/u})).toContainText("current");
    await page.getByRole("tab", {name: "Details"}).click();
    await expect(page.getByText("Current release", {exact: true})).toBeVisible();
    await page.getByRole("tab", {name: "Comments"}).click();
    await expect(page.getByText("Keep this discussion")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", {name: "View history for v1, current"})).toBeVisible();
    await expect(page.getByText("Keep this discussion")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("version")).toBe(first.version.id);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-007-B: the activity list separates same-name service accounts from the reviewer and local publisher", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server, installation} = fixture;
  try {
    const {body} = await publishNew(server, installation, {
      accessSetting: "account_required", content: "<!doctype html><title>Activity</title><p>Wetlands</p>",
      idempotencyKey: "review-activity-attribution",
    });
    const cookies = await signInAdministrator(server, installation);
    const write = async (index: number) => {
      const token = await issueApiKey(server, cookies, ["artifact:read", "comment:write"], "Survey editor");
      await new ApiClient(server, token).openThread(body, `Observation ${index}`, `activity-writer-${index}`);
    };
    await write(1);
    await write(2);
    await page.goto(workspace(body.links.review));
    const comment = page.getByRole("article").filter({hasText: "Observation 1"});
    await comment.getByRole("button", {name: "Resolve", exact: true}).click();
    await expect(comment).toHaveCount(0);
    await page.getByRole("tab", {name: "History"}).click();
    await page.getByRole("button", {name: "Activity"}).click();
    const events = page.locator(".as-activity-list > li");
    await expect(events).toHaveCount(4);
    await expect(events.filter({hasText: "Resolved comment"}).locator("summary")).toContainText("You");
    await expect(events.last().locator("summary")).toContainText("Local API token");
    const created = events.filter({hasText: "Opened comment"});
    await expect(created).toHaveCount(2);
    const inspectWriter = async (index: number) => {
      const row = created.nth(index);
      const summary = row.locator("summary");
      await expect(summary).toContainText("v1");
      await summary.press("Enter");
      const details = row.locator("dd");
      await expect(details.first()).toBeVisible();
      const id = await details.first().innerText();
      await expect(summary).toContainText(`Survey editor · …${id.slice(-8)}`);
      await expect(row.locator("dl")).toContainText(body.version.id);
      await expect(summary.locator("time")).toHaveAttribute("datetime", await details.last().innerText());
      await summary.press("Space");
      await expect(details.first()).toBeHidden();
      return id;
    };
    const first = await inspectWriter(0);
    const second = await inspectWriter(1);
    expect(first).not.toBe(second);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
