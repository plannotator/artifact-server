import {expect, test, type Page} from "@playwright/test";

import {MutableClock} from "../support/agent-dispatch.js";
import {publishNew, publishVersion} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

const content = '<!doctype html><html lang="en"><h1 id="title">Survey results</h1><input aria-label="Local value"></html>';

function openInWorkspace(page: Page, link: string) {
  const url = new URL(link);
  url.searchParams.delete("view");
  return page.goto(url.href);
}

test("CMT-015-B CMT-015-F CMT-021-B PUB-013-B: touch links leave every viewer action reachable, including Exit after hiding controls", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content,
      idempotencyKey: "workspace-touch-review",
    });
    await page.goto(body.links.review);
    const bar = page.getByRole("toolbar", {name: "Artifact viewer controls"});
    await expect(bar.getByRole("button", {name: "Annotate mode"})).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const checkWidth = async (width: number): Promise<void> => {
      await page.setViewportSize({height: 844, width});
      const targets = bar.getByRole("button");
      await expect(targets).toHaveCount(5);
      await Promise.all((await targets.all()).map(async (target) => {
        await expect(target).toBeInViewport({ratio: 1});
        // Read the browser's own dimensions. Subtracting rounded screen
        // coordinates can lose a fraction of a pixel at a fractional origin.
        const bounds = await target.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return {width: rect.width, height: rect.height};
        });
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }));
      const row = await bar.boundingBox();
      expect(row?.height).toBe(44);
    };
    await checkWidth(320);
    await checkWidth(375);
    await checkWidth(390);
    await checkWidth(430);
    await checkWidth(768);
    await page.setViewportSize({height: 640, width: 320});
    await bar.getByRole("button", {name: "Annotate mode"}).tap();
    await expect(bar.getByRole("button", {name: "Interact mode"})).toBeVisible();
    await bar.getByRole("button", {name: "Comments"}).tap();
    const drawer = page.getByRole("complementary", {name: "Comments"});
    await expect(drawer).toBeInViewport({ratio: 0.99});
    await drawer.getByRole("button", {name: "Add a comment"}).tap();
    const editor = drawer.getByRole("textbox", {name: "Add a comment"});
    await editor.fill("Draft on a phone");
    await drawer.getByRole("button", {name: "Minimize"}).tap();
    await drawer.getByRole("button", {name: "Close comments"}).tap();
    await bar.getByRole("button", {name: "Comments"}).tap();
    await drawer.getByRole("button", {name: "Resume draft"}).tap();
    await expect(editor).toHaveValue("Draft on a phone");
    await drawer.getByRole("button", {name: "Discard"}).tap();
    await drawer.getByRole("button", {name: "Close comments"}).tap();
    await expect(bar.getByRole("button", {name: "Comments"})).toBeFocused();
    await bar.getByRole("button", {name: "Share"}).tap();
    await expect(page.getByRole("dialog", {name: "Share artifact"})).toBeVisible();
    await page.keyboard.press("Escape");
    await bar.getByRole("button", {name: "More"}).tap();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", {name: "Download file"}).tap(),
    ]);
    expect(download.suggestedFilename()).toContain("index.html");
    await page.getByRole("button", {name: "Hide viewer controls"}).tap();
    await expect(bar).toBeHidden();
    const exit = page.getByRole("button", {name: "Exit full screen"});
    await expect(exit).toBeInViewport({ratio: 1});
    await page.getByRole("button", {name: "Show viewer controls"}).tap();
    await expect(bar).toBeVisible();
    await bar.getByRole("button", {name: "More"}).tap();
    await page.getByRole("button", {name: "Hide viewer controls"}).tap();
    await exit.tap();
    await expect(page).not.toHaveURL(/view=focus/u);
    await expect(page).toHaveURL(new RegExp(body.version.id, "u"));
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-001-B CMT-003-F: whole-version and file notes stay distinct from a lost anchor, and a placed marker keeps its number", async ({browser}) => {
  const clock = new MutableClock();
  const fixture = await startBrowserFixture(browser, {clock});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content,
      idempotencyKey: "review-target-types",
    });
    const subject = {artifactId: body.artifact.id, versionId: body.version.id};
    await createThreadOverApi(fixture, {...subject, body: "General", idempotencyKey: "workspace-note-general"});
    // This pin is second. Adjacent HTTP writes can otherwise share a millisecond.
    clock.advance(1);
    const placed = await createThreadOverApi(fixture, {
      ...subject,
      anchor: {htmlAnchor: {selector: "#title", tagName: "H1"}, originalText: "Survey results"},
      body: "Placed",
      idempotencyKey: "workspace-note-heading",
      path: "index.html",
    });
    clock.advance(1);
    await createThreadOverApi(fixture, {...subject, body: "Page note", idempotencyKey: "workspace-note-file", path: "index.html"});
    await createThreadOverApi(fixture, {
      ...subject,
      anchor: {htmlAnchor: {selector: "#absent", tagName: "P"}, originalText: "Missing words"},
      body: "Lost",
      idempotencyKey: "workspace-note-lost",
      path: "index.html",
    });
    await localLogin(fixture);
    await openInWorkspace(page, body.links.review);
    await page.reload();
    await page.getByRole("tab", {name: "Comments"}).click();
    const cards = page.getByRole("article");
    await expect(cards.filter({hasText: "General"})).toContainText("Whole version");
    await expect(cards.filter({hasText: "Lost"})).toContainText("Location unavailable");
    await expect(cards.filter({hasText: "Location unavailable"})).toHaveCount(1);
    await expect(cards.filter({hasText: "Lost"})).toContainText("Missing words");
    const marker = page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .locator("button[data-plannotator-marker]");
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAttribute("data-annotation-id", placed.id);
    await expect(marker).toHaveText("2");
    await marker.click();
    const card = cards.filter({hasText: "Placed"});
    await expect(card).toHaveAttribute("aria-current", "true");
    await expect(card.getByRole("button", {name: /2.*Survey results/u})).toBeVisible();
    await cards.filter({hasText: "General"}).getByRole("button", {name: "Resolve"}).click();
    await expect(cards.filter({hasText: "General"})).toHaveCount(0);
    await expect(marker).toHaveText("2");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DIF-001-B DIF-001-F DIF-004-B: comparison recovers in place, changes direction, and opens files on the side that still has them", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const first = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content,
      idempotencyKey: "history-review-old",
      path: "before.html",
    });
    const second = await publishVersion(fixture.server, fixture.installation, {
      artifactId: first.body.artifact.id,
      content: content.replace("Survey results", "New survey"),
      expectedCurrentVersionId: first.body.version.id,
      idempotencyKey: "history-review-new",
      path: "after.html",
    });
    await localLogin(fixture);
    await openInWorkspace(page, second.body.links.review);
    await page.getByRole("tab", {name: "History"}).click();
    const endpoint = "**/api/v1/artifacts/*/comparisons?*";
    await page.route(endpoint, (route) => route.fulfill({
      json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Comparison interrupted."}},
      status: 503,
    }), {times: 1});
    const compare = page.getByRole("button", {exact: true, name: "Compare"});
    await compare.click();
    const panel = page.getByRole("tabpanel", {name: "History"});
    await expect(panel.getByRole("alert")).toContainText("Comparison interrupted.");
    const from = panel.getByRole("combobox", {name: "From"});
    const to = panel.getByRole("combobox", {name: "To"});
    await expect(from).toHaveValue(first.body.version.id);
    await expect(to).toHaveValue(second.body.version.id);
    await panel.getByRole("button", {name: "Retry comparison"}).click();
    await panel.getByRole("button", {name: /Removed.*before.html/u}).click();
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByText("Survey results")).toBeVisible();
    await page.getByRole("tab", {name: "Files"}).click();
    await page.getByRole("tab", {name: "History"}).click();
    await panel.getByRole("button", {name: /Added.*after.html/u}).click();
    await expect(preview.getByText("New survey")).toBeVisible();
    await from.selectOption(second.body.version.id);
    await expect(compare).toBeDisabled();
    await expect(panel.getByText("Changed files")).toHaveCount(0);
    await to.selectOption(first.body.version.id);
    await compare.click();
    await expect(panel.getByRole("button", {name: /Removed.*after.html/u})).toBeVisible();
    await expect(panel.getByRole("button", {name: /Added.*before.html/u})).toBeVisible();

    const delayed = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    await page.route(endpoint, async (route) => {
      const response = await route.fetch();
      await delayed.promise;
      await route.fulfill({response});
      finished.resolve();
    }, {times: 1});
    await compare.click();
    await expect(page.getByRole("button", {name: "Comparing…"})).toBeDisabled();
    await from.selectOption(first.body.version.id);
    await to.selectOption(second.body.version.id);
    await compare.click();
    await expect(panel.getByRole("button", {name: /Added.*after.html/u})).toBeVisible();
    delayed.resolve();
    await finished.promise;
    await expect(panel.getByRole("button", {name: /Added.*after.html/u})).toBeVisible();
    await expect(panel.getByRole("button", {name: /Added.*before.html/u})).toHaveCount(0);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B: changes in panel visibility settle in one frame size and preserve the live document", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content,
      idempotencyKey: "workspace-frame-layout",
      name: "A long release name ".repeat(5).trim(),
    });
    await localLogin(fixture);
    await openInWorkspace(page, body.links.review);
    const frame = page.locator(".as-artifact-frame");
    const input = frame.contentFrame().frameLocator("iframe").getByRole("textbox", {name: "Local value"});
    await page.getByRole("button", {name: "Interact mode"}).click();
    await input.fill("Preserve my edit");
    await expect(page.getByRole("tab", {name: "Comments 0"})).toHaveAttribute("aria-selected", "true");
    await expect(frame).toHaveCSS("width", "668px");
    await page.setViewportSize({height: 900, width: 1440});
    await expect(frame).toHaveCSS("width", "796px");
    const history = page.getByRole("tab", {name: "History"});
    await history.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", {name: "Details"})).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.getByRole("tab", {name: "Comments"})).toBeFocused();
    await page.getByRole("heading", {name: /long release/u}).click();
    const widths = await frame.evaluateHandle(async (element) => {
      const values: number[] = [];
      const observer = new ResizeObserver(([entry]) => {
        if (entry !== undefined) values.push(entry.contentRect.width);
      });
      observer.observe(element);
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      values.length = 0;
      return {observer, values};
    });
    await page.keyboard.press("[");
    await expect(frame).toHaveCSS("width", "1056px");
    await expect.poll(() => widths.evaluate((log) => log.values)).toEqual([1056]);
    await page.keyboard.press("[");
    await expect(frame).toHaveCSS("width", "796px");
    await expect.poll(() => widths.evaluate((log) => log.values)).toEqual([1056, 796]);
    await page.getByRole("button", {name: "Close inspector"}).click();
    await expect(frame).toHaveCSS("width", "1148px");
    await expect.poll(() => widths.evaluate((log) => log.values)).toEqual([1056, 796, 1148]);
    await page.getByRole("button", {name: "Open inspector"}).click();
    await expect(frame).toHaveCSS("width", "796px");
    await expect.poll(() => widths.evaluate((log) => log.values)).toEqual([1056, 796, 1148, 796]);
    await widths.evaluate((log) => log.observer.disconnect());
    await widths.dispose();
    await expect(input).toHaveValue("Preserve my edit");
    const full = page.getByRole("button", {exact: true, name: "Full screen"});
    await page.getByRole("heading", {name: /long release/u}).hover();
    await full.hover();
    await expect(page.getByRole("tooltip", {name: "Full screen (F)"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    await page.emulateMedia({reducedMotion: "reduce"});
    await page.getByRole("heading", {name: /long release/u}).hover();
    await page.getByRole("button", {name: "Share"}).focus();
    await page.keyboard.press("Tab");
    await expect(full).toBeFocused();
    await expect(page.getByRole("tooltip", {name: "Full screen (F)"})).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("tooltip", {name: "Full screen (F)"})).toBeHidden();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-001-B DRF-001-B ART-010-B: posting and resolving obey the viewed version while the catalog retains its total", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const first = (await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content, idempotencyKey: "rail-count-first", name: "Survey history",
    })).body;
    const second = (await publishVersion(fixture.server, fixture.installation, {
      artifactId: first.artifact.id, content: content.replace("results", "counts"),
      expectedCurrentVersionId: first.version.id, idempotencyKey: "rail-count-second",
    })).body;
    await createThreadOverApi(fixture, {
      artifactId: first.artifact.id, body: "Check the total", idempotencyKey: "rail-count-initial",
      versionId: second.version.id,
    });
    await localLogin(fixture);
    await openInWorkspace(page, second.links.review);
    const rail = page.getByRole("button", {name: /Survey history.*across versions/u});
    await expect(rail).toHaveAccessibleName(/1 comment across versions/u);
    await page.keyboard.press("c");
    const comment = page.getByRole("textbox", {name: "Add a comment"});
    await expect(comment).toBeFocused();
    const post = page.getByRole("button", {name: "Post comment"});
    await comment.fill("    ");
    await expect(post).toBeDisabled();
    await comment.fill("x".repeat(8193));
    await expect(post).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("Remove 1.");
    await comment.fill("A note to discard");
    await page.keyboard.press("Escape");
    await page.getByRole("button", {name: "Resume draft"}).click();
    await expect(comment).toHaveValue("A note to discard");
    await page.getByRole("button", {name: "Discard"}).click();
    await page.getByRole("button", {name: "Add a comment"}).click();
    await expect(comment).toHaveValue("");
    await comment.fill("  " + "x".repeat(8192) + " ");
    await expect(post).toBeEnabled();
    await page.keyboard.press("Control+Enter");
    await expect(rail).toHaveAccessibleName(/2 comments across versions/u);
    await expect(page.getByRole("tab", {name: "Comments 2"})).toBeVisible();
    await page.getByRole("button", {name: "View history for v2"}).click();
    await page.getByRole("button", {name: /^Version 1/u}).click();
    await expect(page.getByRole("button", {name: "View history for v1, past version"})).toBeVisible();
    await expect(page.getByRole("tab", {name: "Comments 0"})).toBeVisible();
    await expect(rail).toHaveAccessibleName(/2 comments across versions/u);
    await page.getByRole("button", {name: "Make current"}).click();
    await page.getByRole("button", {name: "Cancel"}).click();
    await expect(page.getByRole("button", {name: /^Version 2/u})).toContainText("current");
    await page.getByRole("button", {name: /^Version 2/u}).click();
    await page.getByRole("tab", {name: "Comments 2"}).click();
    await page.getByRole("article").filter({hasText: "Check the total"}).getByRole("button", {name: "Resolve"}).click();
    const filter = page.getByRole("combobox", {name: "Comment filter"});
    await expect(filter.locator("option")).toHaveText(["Open (1)", "All unsent (2)", "Resolved (1)", "Sent (0)"]);
    await filter.selectOption("resolved");
    await page.getByRole("button", {name: "Reopen"}).click();
    await filter.selectOption("open");
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(rail).toHaveAccessibleName(/2 comments across versions/u);
    await page.reload();
    await expect(rail).toHaveAccessibleName(/2 comments across versions/u);
    await expect(page.getByRole("tab", {name: "Comments 2"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-B CMT-015-F: a tablet keeps a docked editor open on rotation and respects an explicit close", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content, idempotencyKey: "workspace-tablet-draft",
    });
    const landscape = {width: 1366, height: 1024};
    const portrait = {width: 1024, height: 1366};
    const skip = page.getByRole("link", {name: "Skip to artifact preview"});
    const open = page.getByRole("button", {name: "Open inspector"});
    await page.setViewportSize(landscape);
    await openInWorkspace(page, body.links.review);
    await page.getByRole("button", {name: "Add a comment"}).tap();
    const editor = page.getByRole("textbox", {name: "Add a comment"});
    await editor.fill("Add dates to the title");
    await page.setViewportSize(portrait);
    // The skip link disappears while the file is behind the drawer.
    await expect(skip).toHaveCount(0);
    await page.getByRole("button", {name: "Interact mode"}).focus();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("Add dates to the title");
    await page.setViewportSize(landscape);
    await expect(skip).toHaveCount(1);
    await expect(editor).toBeFocused();
    await page.getByRole("button", {name: "Close inspector"}).tap();
    await expect(open).toBeVisible();
    await page.setViewportSize(portrait);
    await open.tap();
    await expect(skip).toHaveCount(0);
    await expect(editor).toHaveValue("Add dates to the title");
    await page.getByRole("button", {name: "Close inspector"}).tap();
    await expect(open).toBeFocused();
    await page.setViewportSize(landscape);
    await open.tap();
    await expect(page.getByRole("separator", {name: "Artifact inspector width"})).toHaveCount(1);
    await expect(skip).toHaveCount(1);
    await expect(editor).toHaveValue("Add dates to the title");

    // After returning to the file, rotating should not cover it with an
    // editor we are no longer using. Reopening still restores the words.
    await editor.focus();
    await page.getByRole("button", {name: "Interact mode"}).focus();
    await page.setViewportSize(portrait);
    await expect(open).toBeVisible();
    await open.tap();
    await expect(editor).toHaveValue("Add dates to the title");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B CMT-015-F: resetting a panel follows the responsive default without changing the other panel or the file", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content, idempotencyKey: "workspace-panel-width-reset",
    });
    await openInWorkspace(page, body.links.review);
    const catalog = page.getByRole("separator", {name: "Artifact catalog width"});
    const inspector = page.getByRole("separator", {name: "Artifact inspector width"});
    const frame = page.locator(".as-artifact-frame");
    const input = frame.contentFrame().frameLocator("iframe").getByRole("textbox", {name: "Local value"});
    await page.getByRole("button", {name: "Interact mode"}).click();
    await input.fill("Keep working here");
    await catalog.press("Home");
    await expect(catalog).toHaveAttribute("aria-valuenow", "240");
    await catalog.press("End");
    await expect(catalog).toHaveAttribute("aria-valuenow", "520");
    await inspector.press("ArrowLeft");
    await expect(inspector).toHaveAttribute("aria-valuenow", "350");
    await catalog.press("Shift+Enter");
    await expect(catalog).toBeFocused();
    await expect(catalog).toHaveAttribute("aria-valuetext", "248 pixels");
    await expect(inspector).toHaveAttribute("aria-valuenow", "350");
    await page.setViewportSize({width: 1440, height: 900});
    await expect(catalog).toHaveAttribute("aria-valuenow", "260");
    await expect(inspector).toHaveAttribute("aria-valuenow", "350");
    const hit = inspector.locator(".as-panel-edge__hit");
    await hit.hover({position: {x: 5, y: 882}});
    const hint = page.getByRole("tooltip", {name: /Shift-click to reset width/u});
    await expect(hint).toBeInViewport({ratio: 1});
    await hit.click({modifiers: ["Shift"]});
    await expect(inspector).toHaveAttribute("aria-valuenow", "352");
    await expect(input).toHaveValue("Keep working here");
    await expect(frame).toHaveCSS("width", "796px");
    await page.reload();
    await page.setViewportSize({width: 1280, height: 800});
    await expect(catalog).toHaveAttribute("aria-valuenow", "248");
    await expect(inspector).toHaveAttribute("aria-valuenow", "340");
    await expect(frame).toHaveCSS("width", "668px");
  } finally {
    await stopBrowserFixture(fixture);
  }
});
