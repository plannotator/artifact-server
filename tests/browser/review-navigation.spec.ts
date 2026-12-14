import {expect, test, type Page} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

const pageHtml = `<!doctype html><html lang="en"><title>Inlet</title>
  <style>body{margin:36px}h1{font:24px/1.3 sans-serif}</style>
  <h1 id="title">North shore</h1><input aria-label="Field notes"/>
  <details><summary>Weather</summary>Cloudy at noon</details>
  <button onclick="this.textContent='Marked'">Mark site</button>
  <div style="height:1400px"></div><h2 id="dock">Dock</h2><div style="height:760px"></div></html>`;

function regular(link: string) {
  const url = new URL(link);
  url.searchParams.delete("view");
  return url.href;
}

function documentIn(page: Page) {
  return page.frameLocator(".as-artifact-frame").frameLocator("iframe");
}

test("CMT-015-B CMT-015-F: shortcut preferences persist, fields keep their keys and layers return focus", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const guide = (await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: pageHtml, idempotencyKey: "review-navigation-keyboard-guide",
    })).body;
    await page.goto(regular(guide.links.review));
    const preview = page.locator(".as-preview-panel");
    const search = page.getByRole("searchbox", {name: "Search artifacts"});
    await expect(documentIn(page).getByText("North shore")).toBeVisible();
    const url = page.url();
    await preview.focus();
    await page.keyboard.press("Shift+?");
    const help = page.getByRole("dialog", {name: "Keyboard shortcuts"});
    await expect(help).toBeInViewport({ratio: 1});
    const toggle = help.getByRole("checkbox", {name: "Enable single-key shortcuts"});
    await toggle.uncheck();
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    await page.reload();
    await expect(documentIn(page).getByText("North shore")).toBeVisible();
    await preview.focus();
    const keys = "jkfc[]/?";
    await page.keyboard.type(keys);
    await expect(help).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Add a comment"})).not.toHaveAttribute("aria-keyshortcuts", "C");
    await expect(page.getByRole("tab", {name: "History"})).toBeVisible();
    await expect(preview).toBeFocused();
    await expect(page).toHaveURL(url);
    const open = page.getByRole("button", {name: "Keyboard shortcuts"});
    await open.click();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await page.keyboard.press("[");
    await expect(search).toBeHidden();
    await page.keyboard.press("/");
    await expect(search).toBeFocused();
    await page.keyboard.type(keys);
    await expect(search).toHaveValue(keys);
    await page.keyboard.press("Escape");
    await expect(search).toHaveValue("");
    await preview.focus();
    await preview.dispatchEvent("keydown", {bubbles: true, isComposing: true, key: "f"});
    await preview.press("Alt+f");
    await expect(page).toHaveURL(url);
    await preview.press("c");
    const comment = page.getByRole("textbox", {name: "Add a comment"});
    await expect(comment).toBeFocused();
    await page.keyboard.type(keys);
    await expect(comment).toHaveValue(keys);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", {name: "Resume draft"})).toBeFocused();
    await page.getByRole("button", {name: "Interact mode"}).click();
    const notes = documentIn(page).getByRole("textbox", {name: "Field notes"});
    await notes.focus();
    await page.keyboard.type(keys);
    await expect(notes).toHaveValue(keys);
    await expect(page).toHaveURL(url);
    await expect(help).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Interact mode"})).toHaveAttribute("aria-pressed", "true");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-F: Review stays usable when the browser denies access to site preferences", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: pageHtml, idempotencyKey: "review-preferences-denied",
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      if (window !== window.top) return;
      Object.defineProperty(window, "localStorage", {
        get() { throw new DOMException("Site data unavailable", "SecurityError"); },
      });
    });
    await page.goto(regular(body.links.review));
    await expect(documentIn(page).getByText("North shore")).toBeVisible();
    const separator = page.getByRole("separator", {name: "Artifact catalog width"});
    const original = await separator.getAttribute("aria-valuenow");
    if (original === null) throw new Error("Missing catalog width.");
    await separator.press("ArrowRight");
    await expect(separator).not.toHaveAttribute("aria-valuenow", original);
    await separator.press("Shift+Enter");
    await expect(separator).toHaveAttribute("aria-valuenow", original);
    await page.getByRole("button", {name: "Use light theme"}).click();
    await expect(page.getByRole("button", {name: "Use dark theme"})).toBeVisible();
    await page.getByRole("button", {name: "Keyboard shortcuts"}).click();
    await page.getByRole("checkbox", {name: "Enable single-key shortcuts"}).uncheck();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("c");
    await expect(page.getByRole("button", {name: "Add a comment"})).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B CMT-015-F: touch and keyboard reach every tablet control, dismiss the top layer and leave the document intact", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const guide = (await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: pageHtml, idempotencyKey: "review-navigation-tablet-controls",
      name: "North shore survey · ".repeat(5).trim(),
    })).body;
    await page.setViewportSize({width: 768, height: 900});
    await page.goto(regular(guide.links.review));
    const doc = documentIn(page);
    const interact = page.getByRole("button", {name: "Interact mode"});
    const inspector = page.getByRole("button", {name: "Open inspector"});
    await interact.tap();
    await doc.getByText("Weather").tap();
    await expect(doc.getByText("Cloudy at noon")).toBeVisible();
    await doc.getByRole("button", {name: "Mark site"}).tap();
    await expect(doc.getByRole("button", {name: "Marked"})).toBeVisible();
    const field = doc.getByRole("textbox", {name: "Field notes"});
    await field.fill("Unsubmitted page state");
    const checkLayout = async (width: number): Promise<void> => {
      await page.setViewportSize({width, height: 880});
      await expect(interact).toBeInViewport({ratio: 1});
      await expect(page.getByRole("button", {name: "Annotate mode"})).toBeInViewport({ratio: 1});
      await expect(page.getByRole("button", {name: "Share", exact: true})).toBeInViewport({ratio: 1});
      const title = page.getByRole("heading", {name: /North shore survey/u});
      expect((await title.boundingBox())?.width).toBeGreaterThan(70);
      await expect(inspector).toBeInViewport({ratio: 1});
      await inspector.tap();
      const close = page.getByRole("button", {name: "Close inspector"});
      await expect(close).toBeInViewport({ratio: 1});
      await expect(page.getByRole("tab", {name: /Comments/u})).toBeFocused();
      // An inert pane remains visible. Attempt to focus it behind the drawer.
      await interact.focus();
      await expect(page.getByRole("tab", {name: /Comments/u})).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(inspector).toBeFocused();
      await expect(field).toHaveValue("Unsubmitted page state");
      await expect(doc.getByRole("button", {name: "Marked"})).toBeVisible();
      await expect(interact).toHaveAttribute("aria-pressed", "true");
    };
    await checkLayout(768);
    await checkLayout(820);
    await checkLayout(1024);
    await page.setViewportSize({width: 390, height: 844});
    const open = page.getByRole("button", {name: "Open artifact catalog"});
    await open.tap();
    const filter = page.getByRole("button", {name: /Filter artifacts/u});
    await filter.click();
    await expect(page.getByRole("radio", {name: "With comments"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filter).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await expect(field).toHaveValue("Unsubmitted page state");
    await page.getByRole("button", {name: "Annotate mode"}).tap();
    await doc.getByRole("heading", {name: "North shore"}).tap();
    const editor = page.getByRole("textbox", {name: "Comment on selection"});
    await editor.fill("Move this label");
    await expect(page.getByRole("button", {name: "Post comment"})).toBeInViewport({ratio: 1});
    await expect(doc.getByRole("heading", {name: "North shore"})).toBeInViewport({ratio: 1});
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(page.getByRole("button", {name: "Close inspector"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(inspector).toBeVisible();
    await expect(page.getByRole("button", {name: "Annotate mode"})).toHaveAttribute("aria-pressed", "true");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-B CMT-015-F: Back closes a phone discussion without losing the reply, mode or document scroll", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const guide = (await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: pageHtml, idempotencyKey: "review-navigation-phone-reply",
    })).body;
    await createThreadOverApi(fixture, {
      artifactId: guide.artifact.id, body: "Question about the pier",
      anchor: {htmlAnchor: {selector: "#dock", tagName: "H2"}, originalText: "Dock"},
      idempotencyKey: "phone-reply-thread", path: "index.html", versionId: guide.version.id,
    });
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(guide.links.review);
    const doc = documentIn(page);
    await page.getByRole("button", {name: "Annotate mode"}).tap();
    await doc.locator("#dock").scrollIntoViewIfNeeded();
    const marker = doc.locator("button[data-plannotator-marker]");
    await expect(marker).toBeInViewport();
    const offset = () => doc.locator("body").evaluate((element) => element.ownerDocument.defaultView?.scrollY ?? 0);
    await marker.tap();
    const sheet = page.getByRole("complementary", {name: "Comments"});
    await expect(sheet.getByRole("article")).toHaveAttribute("aria-current", "true");
    const trigger = sheet.getByRole("button", {name: "Reply", exact: true});
    await trigger.tap();
    const reply = sheet.getByRole("textbox", {name: "Reply", exact: true});
    await reply.fill("Keep the dock visible");
    const before = await offset();
    expect(before).toBeGreaterThan(500);
    const exact = page.url();
    // Some browsers shrink the page for the keyboard. Keep the active field
    // and both ways out reachable before and after a change of orientation.
    const checkReply = async (width: number, height: number): Promise<void> => {
      await page.setViewportSize({width, height});
      await expect(reply).toBeFocused();
      await expect(reply).toBeInViewport({ratio: 1});
      await expect(sheet.getByRole("button", {name: "Post reply"})).toBeInViewport({ratio: 1});
      await expect(sheet.getByRole("button", {name: "Close comments"})).toBeInViewport({ratio: 1});
    };
    await checkReply(390, 395);
    await checkReply(320, 342);
    await checkReply(740, 320);
    await checkReply(390, 844);
    await expect(reply).toHaveValue("Keep the dock visible");
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(exact);
    await expect(page.getByRole("button", {name: "Interact mode"})).toBeVisible();
    await expect.poll(offset).toBe(before);
    await page.getByRole("button", {name: /Comments 1 open/u}).tap();
    await expect(reply).toHaveValue("Keep the dock visible");
    await reply.focus();
    await page.keyboard.press("Escape");
    await expect(sheet.getByRole("button", {name: "Resume reply"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("button", {name: /Comments 1 open/u})).toBeFocused();
    await expect.poll(offset).toBe(before);

    // A whole-version note shares this space but has its own draft and controls.
    await page.getByRole("button", {name: /Comments 1 open/u}).tap();
    await sheet.getByRole("button", {name: "Add a comment"}).tap();
    const note = sheet.getByRole("textbox", {name: "Add a comment"});
    await note.fill("Also check the tide table");
    await page.setViewportSize({width: 740, height: 320});
    await expect(sheet.getByRole("button", {name: "Discard", exact: true})).toBeInViewport({ratio: 1});
    await expect(note).toBeInViewport({ratio: 1});
    await expect(sheet.getByRole("button", {name: "Post comment"})).toBeInViewport({ratio: 1});
    await sheet.getByRole("button", {name: "Minimize"}).tap();
    await expect(sheet.getByRole("button", {name: "Resume draft"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B: viewer controls stay readable over black, white and patterned pages and move out of the footer", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const check = async (name: string, background: string, width: number): Promise<void> => {
      const guide = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: `<!doctype html><html lang="en"><title>Chart</title>
          <style>body{background:${background}}button{position:fixed;bottom:18px;left:49%;height:40px}</style>
          <button onclick="this.textContent='Saved'">Save</button></html>`,
        idempotencyKey: `review-embedded-controls-${name}`,
      })).body;
      await page.setViewportSize({width, height: 900});
      await page.goto(guide.links.review);
      const tools = page.getByRole("toolbar", {name: "Artifact viewer controls"});
      const exit = page.getByRole("button", {name: "Exit full screen"});
      await expect(tools).toBeInViewport({ratio: 1});
      await expect(tools).toHaveCSS("background-color", /^rgb\(/u);
      await expect.poll(async () => {
        const bounds = await tools.boundingBox();
        return bounds === null ? -1 : Math.round(bounds.x + bounds.width / 2);
      }).toBe(width / 2);
      await tools.getByRole("button", {name: "Interact mode"}).click();
      await tools.getByRole("button", {name: "Hide viewer controls"}).click();
      await expect(tools).toBeHidden();
      await expect(exit).toBeInViewport({ratio: 1});
      const document = documentIn(page);
      await document.getByRole("button", {name: "Save"}).click();
      await expect(document.getByRole("button", {name: "Saved"})).toBeVisible();
      await page.getByRole("button", {name: "Show viewer controls"}).click();
      await expect(tools).toBeInViewport({ratio: 1});
      await exit.click();
      await expect(page).not.toHaveURL(/view=focus/u);
      await expect(document.getByRole("button", {name: "Saved"})).toBeVisible();
    };
    await page.emulateMedia({reducedMotion: "reduce"});
    await check("white", "white", 1440);
    await page.getByRole("button", {name: "Use light theme"}).click();
    await page.emulateMedia({reducedMotion: "no-preference"});
    await check("black", "black", 1280);
    await check("stripe", "repeating-linear-gradient(45deg,black 0 2px,white 2px 4px)", 1440);
    await page.emulateMedia({forcedColors: "active"});
    await check("contrast", "white", 1280);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
