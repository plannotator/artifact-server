import {expect, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";
import {createReplyOverApi, createThreadOverApi} from "./comment-api.js";

async function publishDiscussion(fixture: BrowserFixture) {
  const {body} = await publishNew(fixture.server, fixture.installation, {
    accessSetting: "account_required",
    content: `<!doctype html><html lang="en"><title>Visit</title>
      <h1 id="survey">Marsh survey</h1><p>North inlet, 9:40 AM.</p>
      <div style="height:1600px"></div><p id="outlet">South outlet</p></html>`,
    idempotencyKey: "review-discussion-guide",
  });
  const subject = {artifactId: body.artifact.id, versionId: body.version.id};
  const first = await createThreadOverApi(fixture, {
    ...subject, body: "Check the tide",
    anchor: {htmlAnchor: {selector: "#survey", tagName: "H1"}, originalText: "Marsh survey"},
    path: "index.html", idempotencyKey: "discussion-guide-tide",
  });
  const second = await createThreadOverApi(fixture, {
    ...subject, body: "Add a date", idempotencyKey: "discussion-guide-date",
  });
  const url = new URL(body.links.review);
  url.searchParams.delete("view");
  return {first, second, url: url.href, ...subject};
}

function reviewAddress(link: URL) {
  const address = new URL(link);
  address.searchParams.sort();
  return address.href;
}

test("CMT-010-B DRF-001-B: retry the same request, correct it and keep newer text when its response arrives late", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    const {url} = await publishDiscussion(fixture);
    const keys: (string | null)[] = [];
    await page.route("**/comments/*/replies?*", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(await route.request().headerValue("Idempotency-Key"));
      if (keys.length <= 2) {
        return route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: `Busy ${keys.length}`}}});
      }
      started.resolve();
      await gate.promise;
      return route.continue();
    });
    await page.goto(url);
    const card = page.getByRole("article").filter({hasText: "Check the tide"});
    const reply = card.getByRole("textbox", {name: "Reply", exact: true});
    const post = card.getByRole("button", {name: "Post reply"});
    await card.getByRole("button", {name: "Reply", exact: true}).click();
    await reply.fill("Low tide");
    await post.click();
    await expect(page.getByRole("alert")).toContainText("Busy 1");
    await post.click();
    await expect(page.getByRole("alert")).toContainText("Busy 2");
    await reply.fill("High tide");
    await post.click();
    await started.promise;
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
    const filter = page.getByRole("combobox", {name: "Comment filter"});
    await filter.selectOption("resolved");
    await expect(card).toHaveCount(0);
    await filter.selectOption("open");
    await expect(reply).toHaveValue("High tide");
    await reply.fill("Check the tide chart again tomorrow.");
    gate.resolve();
    await expect(card.getByText("High tide", {exact: true})).toBeVisible();
    await expect(reply).toHaveValue("Check the tide chart again tomorrow.");
    await filter.selectOption("resolved");
    await filter.selectOption("open");
    await expect(reply).toHaveValue("Check the tide chart again tomorrow.");
    await post.click();
    await expect(card.getByText("2 replies", {exact: true})).toBeVisible();
    await expect(card.getByRole("textbox")).toHaveCount(0);
    await expect(card.getByRole("button", {name: "Reply", exact: true})).toBeVisible();
  } finally {
    gate.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-019-B CMT-019-F: a moderator confirms a specific author's reply before removal, with failure recovery", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const {first, artifactId, url} = await publishDiscussion(fixture);
    const body = "Use this year’s winter count.";
    const remote = await createReplyOverApi(fixture, {
      artifactId, body, threadId: first.id, idempotencyKey: "moderated-agent-reply",
    });
    await page.setViewportSize({width: 320, height: 656});
    await page.goto(url);
    await page.getByRole("button", {name: "Open inspector"}).tap();
    const card = page.getByRole("article").filter({hasText: "Check the tide"});
    const trigger = card.getByRole("button", {name: `Actions for reply by ${remote.author.displayName}`});
    const menu = page.getByRole("menu", {name: /Actions for reply by/u});
    const dialog = page.getByRole("dialog", {name: "Delete this reply?"});
    const show = async () => {
      await trigger.tap();
      await expect(menu.getByRole("menuitem")).toHaveCount(1);
      await menu.getByRole("menuitem", {name: "Delete reply"}).tap();
      await expect(dialog).toBeInViewport({ratio: 1});
      await expect(dialog).toContainText(remote.author.displayName);
      await expect(dialog).toContainText(body);
    };
    let deletions = 0;
    await page.route("**/replies/*?*", (route) => {
      if (route.request().method() === "DELETE" && ++deletions === 1) {
        return route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Unavailable"}}});
      }
      return route.continue();
    });
    await show();
    await dialog.getByRole("button", {name: "Cancel"}).tap();
    await expect(card.getByText(body)).toBeVisible();
    expect(deletions).toBe(0);
    await show();
    const confirm = dialog.getByRole("button", {name: "Delete reply"});
    await confirm.tap();
    await expect(dialog.getByRole("alert")).toContainText("Couldn’t delete");
    await confirm.tap();
    await expect(dialog).toBeHidden();
    await expect(card.getByText(body)).toHaveCount(0);
    await expect(card).toBeFocused();
    await page.reload();
    await page.getByRole("button", {name: "Open inspector"}).tap();
    await expect(card).toBeVisible();
    await expect(card.getByText(body)).toHaveCount(0);
    expect(deletions).toBe(2);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-019-B CMT-019-F: keyboard edits stay on the chosen reply and a short window keeps the new-note editor reachable", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {url} = await publishDiscussion(fixture);
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto(url);
    const thread = page.getByRole("article").filter({hasText: "Check the tide"});
    const other = page.getByRole("article").filter({hasText: "Add a date"});
    const addReply = async (text: string) => {
      await thread.getByRole("button", {name: "Reply", exact: true}).press("Enter");
      const field = thread.getByRole("textbox", {name: "Reply", exact: true});
      await expect(field).toBeFocused();
      await field.fill(text);
      await field.press("Control+Enter");
      await expect(thread.getByText(text, {exact: true})).toBeVisible();
    };
    await addReply("First count");
    await expect(other).toBeInViewport({ratio: 1});
    await expect(thread).toBeInViewport({ratio: 1});
    await addReply("Last count");
    const editReply = async (previous: string, next: string) => {
      const row = thread.getByRole("listitem").filter({hasText: previous});
      const trigger = row.getByRole("button", {name: /Actions for reply by/u});
      await trigger.press("Enter");
      const edit = page.getByRole("menuitem", {name: "Edit reply"});
      await edit.press("Enter");
      const field = thread.getByRole("textbox", {name: "Edit reply"});
      await expect(field).toBeFocused();
      await field.fill("Temporary change");
      await field.press("Escape");
      await expect(trigger).toBeFocused();
      await trigger.press("Enter");
      await edit.press("Enter");
      await expect(field).toHaveValue(previous);
      await field.fill(next);
      await field.press("Control+Enter");
      // A pending textarea can already contain the new text. Wait for its saved row.
      await expect(field).toHaveCount(0);
      await expect(thread.getByText(next, {exact: true})).toBeVisible();
    };
    await editReply("First count", "12 oystercatchers");
    await editReply("Last count", "6 herons");
    await expect(other.getByRole("button", {name: /Actions for reply by/u})).toHaveCount(0);
    await expect(thread.getByText("12 oystercatchers")).toBeVisible();
    await page.setViewportSize({width: 1280, height: 412});
    await page.getByRole("button", {name: "Add a comment"}).click();
    const note = page.getByRole("textbox", {name: "Add a comment"});
    await note.fill("Another visit");
    await expect(note).toBeInViewport({ratio: 1});
    await expect(page.getByRole("button", {name: "Post comment"})).toBeInViewport({ratio: 1});
    await thread.getByText("6 herons").scrollIntoViewIfNeeded();
    await expect(note).toBeInViewport({ratio: 1});
    await expect(thread.getByText("6 herons")).toBeInViewport({ratio: 1});
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-005-B CMT-019-B: resolving a pin moves focus, Undo handles a conflict and restores the same replies", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {first, artifactId, url} = await publishDiscussion(fixture);
    const body = "The tide turns just before noon.";
    await createReplyOverApi(fixture, {
      artifactId, body, threadId: first.id, idempotencyKey: "reply-before-resolving",
    });
    await page.goto(url);
    const marker = page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("button", {name: "Comment 1"});
    await marker.click();
    const marked = page.getByRole("article").filter({hasText: "Check the tide"});
    const next = page.getByRole("article").filter({hasText: "Add a date"});
    await expect(marked).toHaveAttribute("aria-current", "true");
    await marked.getByRole("button", {name: "Resolve"}).press("Enter");
    await expect(page.getByRole("status").filter({hasText: "Comment resolved"})).toBeVisible();
    await expect(next).toBeFocused();
    await expect(marked).toHaveCount(0);
    await expect(marker).toBeHidden();
    const undo = page.getByRole("button", {name: "Undo", exact: true});
    const endpoint = `**/comments/${first.id}?*`;
    await page.route(endpoint, (route) => route.request().method() === "PATCH"
      ? route.fulfill({status: 409, json: {error: {code: "CONFLICT", message: "This conversation has changed."}}})
      : route.continue());
    await undo.click();
    await expect(page.getByRole("alert")).toContainText("This conversation has changed.");
    await expect(marker).toBeHidden();
    await expect(undo).toBeEnabled();
    await page.unroute(endpoint);
    await undo.press("Enter");
    await expect(marked).toBeFocused();
    await expect(marked.getByText(body)).toBeVisible();
    await expect(marker).toBeVisible();
    await expect(undo).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page).toHaveURL((actual) => reviewAddress(actual) === reviewAddress(new URL(url)));
    await page.reload();
    await expect(marked.getByText(body)).toBeVisible();
    await expect(marker).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-F CMT-016-B: repeated comment refresh failures show stale data and keep the draft and scroll position", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const retry = Promise.withResolvers<void>();
  try {
    const {url} = await publishDiscussion(fixture);
    await page.goto(url);
    const target = page.frameLocator(".as-artifact-frame").frameLocator("iframe").locator("#outlet");
    await target.scrollIntoViewIfNeeded();
    const scrollTop = () => target.evaluate((element) => element.ownerDocument.defaultView?.scrollY ?? 0);
    const position = await scrollTop();
    expect(position).toBeGreaterThan(300);
    const notes = page.getByRole("article");
    await expect(notes).toHaveCount(2);
    await page.getByRole("button", {name: "Add a comment"}).click();
    const draft = page.getByRole("textbox", {name: "Add a comment"});
    await draft.fill("Does this include the south outlet?");
    let attempts = 0;
    await page.route("**/artifacts/*/comments?*", async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.has("dispatched") || params.has("since")) return route.continue();
      if (++attempts === 2) await retry.promise;
      if (attempts > 2) return route.continue();
      return route.fulfill({status: 503, json: {error: {
        code: "TEMPORARILY_UNAVAILABLE", message: `Read failure ${attempts}.`,
      }}});
    });
    await page.getByRole("button", {name: "Reload", exact: true}).click();
    const problem = page.getByRole("alert");
    await expect(problem).toContainText("Showing previously loaded comments.");
    await expect(problem).toContainText("Read failure 1.");
    await expect(notes).toHaveCount(2);
    const again = page.getByRole("button", {name: "Retry comments"});
    await again.click();
    await expect(page.getByRole("button", {name: "Retrying…"})).toBeDisabled();
    retry.resolve();
    await expect(problem).toContainText("Read failure 2.");
    await again.press("Enter");
    await expect(problem).toHaveCount(0);
    await expect(notes).toHaveCount(2);
    await expect(draft).toHaveValue("Does this include the south outlet?");
    await expect(page).toHaveURL((actual) => reviewAddress(actual) === reviewAddress(new URL(url)));
    expect(await scrollTop()).toBe(position);
    expect(attempts).toBe(3);
  } finally {
    retry.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-019-F: an earlier reply finishing its save leaves a second edit and its focus intact", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const save = Promise.withResolvers<void>();
  try {
    const {url} = await publishDiscussion(fixture);
    await page.goto(url);
    const thread = page.getByRole("article").filter({hasText: "Check the tide"});
    const add = async (message: string) => {
      await thread.getByRole("button", {name: "Reply", exact: true}).click();
      const field = thread.getByRole("textbox", {name: "Reply", exact: true});
      await field.fill(message);
      await field.press("Control+Enter");
      await expect(field).toHaveCount(0);
      await expect(thread.getByText(message, {exact: true})).toBeVisible();
    };
    await add("Morning notes");
    await add("Evening notes");
    const edit = async (text: string) => {
      const item = thread.getByRole("listitem").filter({hasText: text});
      await item.getByRole("button", {name: /Actions for reply/u}).press("Enter");
      await page.getByRole("menuitem", {name: "Edit reply"}).press("Enter");
      return thread.getByRole("textbox", {name: "Edit reply", disabled: false});
    };
    const earlier = await edit("Morning notes");
    await earlier.fill("9 AM");
    await page.route("**/replies/*?*", async (route) => {
      await save.promise;
      await route.continue();
    }, {times: 1});
    await earlier.press("Control+Enter");
    await expect(thread.getByRole("textbox", {name: "Edit reply", disabled: true})).toHaveCount(1);
    const later = await edit("Evening notes");
    await expect(later).toBeFocused();
    await later.fill("Sunset at ");
    save.resolve();
    await expect(thread.getByRole("textbox", {name: "Edit reply", disabled: true})).toHaveCount(0);
    await expect(thread.getByText("9 AM", {exact: true})).toBeVisible();
    await page.keyboard.type("6 PM");
    await expect(later).toHaveValue("Sunset at 6 PM");
    await expect(later).toBeFocused();
  } finally {
    save.resolve();
    await stopBrowserFixture(fixture);
  }
});
