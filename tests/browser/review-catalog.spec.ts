import {expect, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

async function addToCatalog(fixture: BrowserFixture, start: number, count: number): Promise<void> {
  const publish = async (index: number): Promise<void> => {
    if (index >= start + count) return;
    await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content: `<!doctype html><h1>Sample ${index}</h1>`,
      idempotencyKey: `catalog-sample-${index}`,
      name: `Sample ${index}`,
      tags: [index % 2 === 0 ? "tide" : "wind"],
    });
    await publish(index + 4);
  };
  await Promise.all(Array.from({length: 4}, (_, offset) => publish(start + offset)));
}

test("ART-009-B ART-011-B ART-011-F CMT-016-B: filtering, paging and retry keep the selected file and the catalog count separate", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const selected = await publishFiles(fixture, [
      htmlFile("index.html", "Entry"), htmlFile("notes/map.html", "Historical map"),
    ]);
    await createThreadOverApi(fixture, {
      artifactId: selected.artifact.id, versionId: selected.version.id, body: "Map legend",
      idempotencyKey: "catalog-earlier-discussion", path: "notes/map.html",
    });
    await publishFiles(fixture, [htmlFile("index.html", "Newer version")], {previous: selected});
    await addToCatalog(fixture, 1, 24);
    const url = new URL(selected.links.review);
    url.searchParams.delete("view");
    url.searchParams.set("path", "notes/map.html");
    await page.goto(url.href);
    const rail = page.getByRole("complementary", {name: "Artifact catalog"});
    const more = rail.getByRole("button", {name: "Load more"});
    const count = rail.locator(".as-catalog-pagination").getByRole("status");
    const list = rail.locator(".as-catalog__list");
    const selectedRow = rail.getByRole("button", {name: /Field guide.*2 versions/u});
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe").getByRole("heading", {name: "Historical map"});
    await expect(preview).toBeVisible();
    const exact = page.url();
    await expect(count).toContainText("25 artifacts");
    await expect(more).toHaveCount(0);
    await expect(selectedRow).toHaveAccessibleName(/1 comment across versions/u);

    const refresh = rail.getByRole("button", {name: /Refresh artifacts/u});
    await addToCatalog(fixture, 25, 1);
    await refresh.click();
    await expect(count).toContainText("25 loaded");
    await expect(selectedRow).toHaveAttribute("aria-current", "true");
    await expect(page.getByText("Outside list", {exact: true})).toBeVisible();
    const search = rail.getByRole("searchbox");
    await search.fill("unfindable tag");
    await expect(rail.getByText("No matching artifacts")).toBeVisible();
    await expect(rail.getByText(/No results for “unfindable tag”/u)).toBeVisible();
    await expect(selectedRow).toHaveCount(0);
    await expect(page).toHaveURL(exact);
    await expect(preview).toBeVisible();
    await page.getByRole("button", {name: "Filtered out · Clear"}).click();
    await expect(page.getByText("Outside list", {exact: true})).toBeVisible();
    await more.click();
    await expect(count).toContainText("26 artifacts");
    await expect(selectedRow).toHaveAccessibleName(/1 comment across versions/u);
    await expect(selectedRow).toBeFocused();
    await expect(page.getByText("26 / 26", {exact: true})).toBeVisible();

    const filters = rail.getByRole("button", {name: /Filter artifacts/u});
    await filters.click();
    await page.getByRole("checkbox", {name: "tide"}).check();
    await page.getByRole("checkbox", {name: "wind"}).check();
    await page.getByRole("radio", {name: "With comments"}).check();
    await page.getByRole("combobox", {name: "Sort artifacts"}).selectOption("comments");
    await page.keyboard.press("Escape");
    await expect(rail.getByText("No matching artifacts")).toBeVisible();
    await rail.getByRole("button", {name: "Remove tag tide"}).click();
    await rail.getByRole("button", {name: "Remove tag wind"}).click();
    await expect(count).toContainText("1 artifact");
    await expect(selectedRow).toHaveAttribute("aria-current", "true");
    await expect(rail.getByRole("button", {name: "Remove Most comments"})).toBeVisible();
    await rail.getByRole("button", {name: "Remove With comments"}).click();
    await addToCatalog(fixture, 26, 25);
    await refresh.click();
    await expect(count).toContainText("25 loaded");
    await expect(list.locator("[data-result]")).toHaveCount(25);
    await list.evaluate((element) => { element.scrollTop = 480; });
    const failedPage = /\/api\/v1\/artifacts\?.*cursor=/u;
    await page.route(failedPage, (route) => route.fulfill({
      json: {error: {code: "RETRY", message: "Page interrupted."}}, status: 503,
    }), {times: 1});
    await more.press("Enter");
    const retry = rail.getByRole("button", {name: "Retry"});
    await expect(retry).toBeFocused();
    await expect(rail.getByRole("alert")).toContainText("Page interrupted.");
    await expect(list.locator("[data-result]")).toHaveCount(25);
    expect(await list.evaluate((element) => element.scrollTop)).toBe(480);
    await expect(page).toHaveURL(exact);
    await expect(rail.getByRole("button", {name: "Remove Most comments"})).toBeVisible();
    await retry.press("Enter");
    await expect(count).toContainText("50 loaded");
    await more.click();
    await expect(count).toContainText("51 artifacts · End of results");
    await expect(list.locator("[data-result]")).toHaveCount(51);
    await expect(more).toHaveCount(0);
    await expect(selectedRow).toHaveAccessibleName(/1 comment across versions/u);
    await expect(page).toHaveURL(exact);
    await expect(preview).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-016-F ADM-006-F: opening, settings and catalog failures offer their own way back without changing the target", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server} = fixture;
  try {
    const guide = await publishFiles(fixture, [htmlFile("index.html", "First target")]);
    await publishFiles(fixture, [htmlFile("index.html", "Unrelated preview")], {name: "Other"});
    const url = new URL(guide.links.review);
    url.searchParams.delete("view");
    await page.route("**/api/v1/projects", (route) => route.fulfill({
      status: 503, json: {error: {code: "RETRY", message: "Server starting."}},
    }), {times: 1});
    await page.goto(url.href);
    await expect(page.getByText("Server starting.")).toBeVisible();
    await page.getByRole("button", {name: "Try again"}).click();
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByRole("heading", {name: "First target"})).toBeVisible();
    const exact = page.url();
    await page.route("**/api/v1/artifacts?*", (route) => route.fulfill({
      status: 503, json: {error: {code: "RETRY", message: "Catalog connection lost."}},
    }), {times: 1});
    const rail = page.getByRole("complementary", {name: "Artifact catalog"});
    await rail.getByRole("searchbox").fill("Other");
    await expect(rail.getByRole("alert")).toContainText("Catalog connection lost.");
    await expect(rail.getByText("No matching artifacts")).toHaveCount(0);
    await rail.getByRole("button", {name: "Retry"}).click();
    await expect(rail.getByRole("button", {name: /Other.*1 version/u})).toBeVisible();
    await expect(page).toHaveURL(exact);
    await expect(preview.getByRole("heading", {name: "First target"})).toBeVisible();
    await page.route(`**/api/v1/artifacts/${guide.artifact.id}?*`, (route) => route.fulfill({
      status: 503, json: {error: {code: "RETRY", message: "Target metadata unavailable."}},
    }), {times: 1});
    await page.reload();
    await expect(page.getByText("Target metadata unavailable.")).toBeVisible();
    await expect(page.locator(".as-artifact-frame")).toHaveCount(0);
    await page.getByRole("button", {name: "Retry"}).click();
    await expect(preview.getByRole("heading", {name: "First target"})).toBeVisible();
    await expect(page).toHaveURL(exact);
    await page.goto(`${server.baseUrl}/review?project=prj_unknown`);
    await expect(page.getByRole("heading", {name: "Project unavailable"})).toBeVisible();
    await expect(page.getByRole("link", {name: "View projects"})).toHaveAttribute("href", "/review/settings/projects");
    await expect(page.locator(".as-artifact-frame")).toHaveCount(0);
    await page.goto(`${server.baseUrl}/review/settings/unknown`);
    await expect(page.getByRole("link", {name: "View settings"})).toHaveAttribute("href", "/review/settings/projects");
    url.searchParams.set("view", "focus");
    url.searchParams.set("version", "ver_missing");
    await page.goto(url.href);
    await page.getByRole("button", {name: "Choose another artifact"}).click();
    await expect(rail.getByRole("searchbox")).toBeFocused();
    await expect(page.locator(".as-artifact-frame")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("version")).toBe("ver_missing");
    await rail.getByRole("button", {name: /Other.*1 version/u}).click();
    await expect(preview.getByRole("heading", {name: "Unrelated preview"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B CMT-016-B: a phone starts in the list for a project and on the exact file for a link, then Back restores the list", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const guide = await publishFiles(fixture, [
      htmlFile("index.html", "Entry"), htmlFile("pages/birds.html", "Bird survey"),
    ]);
    await addToCatalog(fixture, 1, 15);
    await page.setViewportSize({width: 390, height: 760});
    await page.goto(`${fixture.server.baseUrl}/review?project=prj_default`);
    const rail = page.getByRole("complementary", {name: "Artifact catalog"});
    const list = rail.locator(".as-catalog__list");
    await expect(list.locator("[data-result]")).toHaveCount(16);
    await list.evaluate((node) => { node.scrollTop = 355; });
    const row = list.locator("[data-result]").nth(9);
    const name = await row.locator("strong").innerText();
    await expect(row).toBeInViewport({ratio: 1});
    await row.tap();
    await expect(rail).toBeHidden();
    await expect(page.getByRole("heading", {name, exact: true})).toBeVisible();
    await page.goBack();
    await expect(rail).toBeVisible();
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBe(355);
    await page.goForward();
    await expect(rail).toBeHidden();
    await expect(page.getByRole("heading", {name, exact: true})).toBeVisible();
    const exact = new URL(guide.links.review);
    exact.searchParams.delete("view");
    exact.searchParams.set("path", "pages/birds.html");
    await page.goto(exact.href);
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByText("Bird survey")).toBeVisible();
    await expect(rail).toHaveCount(0);
    await page.getByRole("button", {name: "Open artifact catalog"}).tap();
    await expect(rail).toBeVisible();
    await page.getByRole("button", {name: "Collapse artifact catalog"}).tap();
    await expect(preview.getByText("Bird survey")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("path")).toBe("pages/birds.html");
  } finally {
    await stopBrowserFixture(fixture);
  }
});
