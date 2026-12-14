import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";

import {ApiClient} from "../support/agent-dispatch.js";
import {publishNew, publishVersion} from "../support/publishing.js";
import {fetchVersion} from "../support/runtime-harness.js";
import {startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";

function publish({installation, server}: BrowserFixture, name: string, projectId = "prj_default") {
  return publishNew(server, installation, {
    accessSetting: "public_link",
    content: `<h1>${name}</h1>`,
    idempotencyKey: crypto.randomUUID(),
    name,
    projectId,
  });
}

async function publishReports(fixture: BrowserFixture, count: number) {
  const publishNext = async (index: number): Promise<void> => {
    if (index >= count) return;
    await publish(fixture, `Survey ${index + 1}`);
    await publishNext(index + 6);
  };
  await Promise.all(Array.from({length: 6}, (_, index) => publishNext(index)));
}

test("ADM-005-B ADM-006-F: two releases with the same name stay distinct across pages and a failed load", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server, installation} = fixture;
  try {
    const client = new ApiClient(server, installation.apiToken);
    const projectId = await client.createProject("Marsh studies", crypto.randomUUID());
    const original = await publish(fixture, "Tidal survey", projectId);
    await publishReports(fixture, 24);
    const archived = await client.fetch(`/api/v1/projects/${projectId}/archive`, {
      method: "POST", idempotencyKey: crypto.randomUUID(),
    });
    expect(archived.status).toBe(200);
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    const bulk = page.getByRole("region", {name: "Bulk selection"});
    const next = page.getByRole("button", {name: "Next"});
    await expect(bulk).toContainText("0 selected · 25 loaded · 25 visible");
    await expect(next).toBeDisabled();
    const later = await publish(fixture, "Tidal survey");
    await page.getByRole("button", {name: "Reload"}).tap();
    await expect(next).toBeEnabled();
    const row = page.getByRole("row").filter({hasText: "Tidal survey"});
    const review = row.getByRole("link", {name: /Review Tidal survey/u});
    const raw = row.getByRole("link", {name: "Open raw"});
    await expect(row).toContainText("Default");
    await expect(raw).toHaveAttribute("href", later.body.links.artifact);
    await expect(review).toHaveAttribute("href", `/review?project=prj_default&artifact=${later.body.artifact.id}&version=${later.body.version.id}&view=focus`);
    await row.getByRole("checkbox").tap();
    await page.route("**/administration/public-links?*cursor=*", (route) =>
      route.fulfill({status: 503, json: {error: {code: "OFFLINE", message: "The next page is unavailable."}}}), {times: 1});
    await next.tap();
    await expect(page.getByRole("alert")).toContainText("The next page is unavailable.");
    await expect(row.getByRole("checkbox")).toBeChecked();
    await page.getByRole("button", {name: "Try again"}).tap();
    await expect(bulk).toContainText("1 selected · 26 loaded · 1 visible");
    await expect(row).toContainText("Marsh studies (Archived)");
    await expect(review).toHaveAttribute("href", `/review?project=${projectId}&artifact=${original.body.artifact.id}&version=${original.body.version.id}&view=focus`);
    await expect(raw).toHaveAttribute("href", original.body.links.artifact);
    await row.getByRole("checkbox").tap();
    await page.getByRole("button", {name: "Previous"}).tap();
    await expect(row.getByRole("checkbox")).toBeChecked();
    await expect(row).toBeInViewport({ratio: 1});
    await expect(bulk).toContainText("2 selected · 26 loaded · 25 visible");
    const makePrivate = bulk.getByRole("button", {name: "Make 2 private"});
    await expect(makePrivate).toBeInViewport({ratio: 1});
    await makePrivate.tap();
    const dialog = page.getByRole("dialog");
    const items = dialog.getByRole("listitem");
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText("Default · Version 1");
    await expect(items.last()).toContainText("Marsh studies (Archived) · Version 1");
    await expect(dialog).toContainText("cached copies");
    await dialog.getByRole("button", {name: "Cancel"}).tap();
    await expect(makePrivate).toBeFocused();
    expect((await fetchVersion(server, original.body.links.version)).status).toBe(200);
    expect((await fetchVersion(server, later.body.links.version)).status).toBe(200);
    await bulk.getByRole("button", {name: "Clear selection"}).tap();
    await expect(bulk).toContainText("0 selected · 26 loaded · 25 visible");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-005-B ADM-005-F: 100 links can be reviewed and selected across pages, 101 cannot", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server} = fixture;
  try {
    const oldest = await publish(fixture, "Oldest report");
    await publishReports(fixture, 100);
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    const bulk = page.getByRole("region", {name: "Bulk selection"});
    const next = page.getByRole("button", {name: "Next"});
    const advance = async (pageNumber: number) => {
      await next.tap();
      const toolbar = page.getByRole("group", {name: `Public links, page ${pageNumber}`});
      await expect(toolbar).toBeFocused();
      await expect(toolbar).toBeInViewport({ratio: 1});
    };
    await advance(2);
    await advance(3);
    await advance(4);
    await page.getByRole("button", {name: "Select all loaded (100)"}).tap();
    await expect(bulk).toContainText("100 selected · 100 loaded · 25 visible");
    await advance(5);
    await expect(page.getByRole("button", {name: "Select all (101)"})).toBeDisabled();
    const last = page.getByRole("checkbox", {name: "Select Oldest report"});
    await last.tap();
    await expect(last).not.toBeChecked();
    await expect(bulk.getByRole("alert")).toContainText("Select up to 100 links");
    await expect(bulk).toContainText("100 selected · 101 loaded · 1 visible");
    await bulk.getByRole("button", {name: "Make 100 private"}).tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("listitem")).toHaveCount(100);
    await expect(dialog).not.toContainText("Oldest report");
    await dialog.getByRole("button", {name: "Cancel"}).tap();
    await bulk.getByRole("button", {name: "Clear selection"}).tap();
    await last.tap();
    await page.getByRole("button", {name: "Previous"}).tap();
    await expect(bulk).toContainText("1 selected · 101 loaded · 25 visible");
    await page.getByRole("button", {name: "Select visible (25)"}).tap();
    await expect(bulk).toContainText("26 selected · 101 loaded · 25 visible");
    await bulk.getByRole("button", {name: "Clear selection"}).tap();
    await expect(bulk).toContainText("0 selected · 101 loaded · 25 visible");
    expect((await fetchVersion(server, oldest.body.links.version)).status).toBe(200);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-005-B ADM-005-F: a lost response can be replayed without affecting a different selected release", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server} = fixture;
  try {
    const saved = await publish(fixture, "Beach inventory");
    const target = await publish(fixture, "Cliff report");
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    await page.getByRole("checkbox", {name: "Select Beach inventory"}).click();
    await expect(page.getByRole("checkbox", {name: "Select all visible public links"})).toHaveAttribute("aria-checked", "mixed");
    const requests: (string | null)[] = [];
    // Drop only the response. Chromium still sends the original authenticated request to the server.
    const endpoint = "/administration/public-links/make-private";
    page.on("request", (request) => {
      if (request.url().endsWith(endpoint)) requests.push(request.postData());
    });
    const connection = await page.context().newCDPSession(page);
    await connection.send("Fetch.enable", {patterns: [{requestStage: "Response", urlPattern: `*${endpoint}`}]});
    connection.once("Fetch.requestPaused", ({requestId}) => {
      void connection.send("Fetch.failRequest", {errorReason: "ConnectionReset", requestId});
    });
    const row = page.getByRole("row").filter({hasText: "Cliff report"});
    await row.getByRole("button", {name: "Make private"}).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Cliff report");
    await expect(dialog).not.toContainText("Beach inventory");
    await dialog.getByRole("button", {name: "Make private"}).click();
    await expect(dialog.getByRole("alert")).toContainText("Couldn’t confirm the result");
    expect((await fetchVersion(server, target.body.links.version)).status).toBe(401);
    await connection.detach();
    await dialog.getByRole("button", {name: "Retry request"}).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(row).toHaveCount(0);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain(target.body.version.id);
    expect(requests[0]).toEqual(requests[1]);
    await expect(page.getByRole("checkbox", {name: "Select Beach inventory"})).toBeChecked();
    await expect(page.getByRole("region", {name: "Bulk selection"})).toContainText("1 selected · 1 loaded · 1 visible");
    expect((await fetchVersion(server, saved.body.links.version)).status).toBe(200);
    const accessibility = await new AxeBuilder({page}).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-005-F: opening the listed version and opening the public address follow different releases after an update", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, installation, server} = fixture;
  try {
    const original = await publish(fixture, "Dune survey");
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    const row = page.getByRole("row").filter({hasText: "Dune survey"});
    await expect(row).toContainText("Version 1");
    const newer = await publishVersion(server, installation, {
      artifactId: original.body.artifact.id,
      content: "<h1>Updated dune survey</h1>",
      expectedCurrentVersionId: original.body.version.id,
      idempotencyKey: crypto.randomUUID(),
    });
    const [raw] = await Promise.all([
      page.waitForEvent("popup"),
      row.getByRole("link", {name: "Open raw"}).click(),
    ]);
    await expect(raw.getByRole("heading", {name: "Updated dune survey"})).toBeVisible();
    await raw.close();
    await row.getByRole("link", {name: "Review Dune survey"}).click();
    await expect(page).toHaveURL(new RegExp(original.body.version.id, "u"));
    await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "Dune survey", exact: true})).toBeVisible();
    expect((await fetchVersion(server, newer.body.links.version)).status).toBe(200);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
