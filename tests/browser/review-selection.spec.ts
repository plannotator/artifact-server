import {AxeBuilder} from "@axe-core/playwright";
import {expect, test} from "@playwright/test";

import {MutableClock} from "../support/agent-dispatch.js";
import {publishNew, publishVersion} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi, listThreadsOverApi} from "./comment-api.js";

const sample = `<!doctype html><html lang="en">
  <style>body { margin: 48px; } svg { display: block; width: 100%; height: 120px; }</style>
  <h1 id="heading">Estuary</h1>
  <p id="paragraph">A second item</p>
  <div style="height: 900px"></div>
  <svg id="figure" role="img" aria-label="Inlet" viewBox="0 0 240 80">
    <rect width="240" height="80" fill="#17584a" />
  </svg>
</html>`;

test("CMT-001-B CMT-003-F DRF-001-B: anchored drafts survive a failed request and keep multi-target edits separate from whole-version text", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "selection-draft-and-retry",
    });
    await localLogin(fixture);
    const url = new URL(body.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const heading = document.getByRole("heading", {name: "Estuary"});
    const paragraph = document.locator("#paragraph");
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    const note = page.getByRole("textbox", {name: "Add a comment"});
    await page.getByRole("button", {name: "Add a comment"}).click();
    await note.fill("General draft");
    await heading.click();
    await field.fill("Change the heading");
    await expect(heading).toBeInViewport({ratio: 1});
    await field.press("Escape");
    await expect(note).toHaveValue("General draft");
    await paragraph.click();
    await expect(field).toHaveValue("");
    await field.fill("Change the paragraph");
    await page.getByRole("button", {name: "Cancel"}).click();
    await heading.click();
    await expect(field).toHaveValue("Change the heading");
    await paragraph.click({modifiers: ["Shift"]});
    const targets = page.getByRole("list", {name: "Selected targets"});
    await expect(targets.getByRole("listitem")).toHaveCount(2);
    await expect(field).toHaveValue("Change the heading");
    await targets.getByRole("button", {name: "Remove target 2"}).click();
    await expect(targets.getByRole("listitem")).toHaveCount(1);
    await expect(field).toHaveValue("Change the heading");
    await paragraph.click({modifiers: ["Shift"]});
    await expect(targets.getByRole("listitem")).toHaveCount(2);
    const endpoint = "**/api/v1/artifacts/*/versions/*/comments?*";
    await page.route(endpoint, (route) => route.request().method() === "POST"
      ? route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Could not post."}}})
      : route.continue());
    await page.getByRole("button", {name: "Post comment"}).click();
    await expect(page.getByRole("alert")).toContainText("Could not post.");
    await expect(field).toHaveValue("Change the heading");
    await expect(targets.getByRole("listitem")).toHaveCount(2);
    expect(await listThreadsOverApi(fixture, body.artifact.id)).toHaveLength(0);
    await page.unroute(endpoint);
    await page.getByRole("button", {name: "Retry post"}).click();
    await expect(page.getByRole("article").filter({hasText: "Change the heading"})).toBeVisible();
    const threads = await listThreadsOverApi(fixture, body.artifact.id);
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      anchor: {
        htmlAdditionalTargets: [{anchor: {selector: "#paragraph"}, text: "A second item"}],
        htmlAnchor: {selector: "#heading"},
        originalText: "Estuary",
      },
      body: "Change the heading",
      path: "index.html",
      versionId: body.version.id,
    });
    await expect(note).toHaveValue("General draft");
    page.on("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await expect(note).toHaveValue("General draft");
    await paragraph.click();
    await expect(field).toHaveValue("Change the paragraph");
    await page.getByRole("button", {name: "Discard"}).click();
    await paragraph.click();
    await expect(field).toHaveValue("");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-003-F DRF-001-F: Escape and Shift-click cannot move a pending comment or duplicate a lost response", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const first = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const attempts: string[] = [];
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "pending-selection",
    });
    await localLogin(fixture);
    const url = new URL(body.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const heading = document.getByRole("heading", {name: "Estuary"});
    const paragraph = document.locator("#paragraph");
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    const targets = page.getByRole("list", {name: "Selected targets"}).getByRole("listitem");
    await heading.click();
    await field.fill("One copy only");
    await page.route("**/api/v1/artifacts/*/versions/*/comments?*", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      attempts.push(route.request().headers()["idempotency-key"] ?? "");
      if (attempts.length === 1) {
        // The server persisted the comment but the reply never arrived.
        await first.promise;
        return route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Lost response."}}});
      }
      await retry.promise;
      return route.continue();
    });
    await page.getByRole("button", {name: "Post comment"}).click();
    await expect(field).toBeDisabled();
    await page.keyboard.press("Escape");
    first.resolve();
    await expect(field).toHaveValue("One copy only");
    await expect(targets).toHaveText(["Estuary"]);
    await page.getByRole("button", {name: "Retry post"}).click();
    await expect(field).toBeDisabled();
    await expect.poll(() => attempts.length).toBe(2);
    expect(attempts[0]).toBeTruthy();
    expect(attempts[1]).toBe(attempts[0]);

    const spot = await paragraph.boundingBox();
    if (spot === null) throw new Error("Missing second target.");
    await page.keyboard.down("Shift");
    await page.mouse.click(spot.x + 8, spot.y + 8);
    await page.keyboard.up("Shift");
    await page.keyboard.press("Escape");
    retry.resolve();
    await expect(field).toHaveCount(0);
    await expect(page.getByRole("article")).toContainText("One copy only");
    await expect(page.getByText(/Draft saved/u)).toHaveCount(0);
    const threads = await listThreadsOverApi(fixture, body.artifact.id);
    expect(threads).toMatchObject([{anchor: {originalText: "Estuary"}, body: "One copy only"}]);
    await heading.click();
    await expect(field).toHaveValue("");
    await paragraph.click({modifiers: ["Shift"]});
    await expect(targets).toHaveCount(2);
    await expect(field).toHaveValue("");
  } finally {
    first.resolve();
    retry.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-003-B CMT-003-F: coincident notes share one margin control and open the selected thread without hiding the text", async ({browser}) => {
  const clock = new MutableClock();
  const fixture = await startBrowserFixture(browser, {clock});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "selection-margin-group",
    });
    const addSuggestion = (text: string) =>
      createThreadOverApi(fixture, {
        artifactId: body.artifact.id,
        anchor: {htmlAnchor: {selector: "#heading", tagName: "H1"}, originalText: "Estuary"},
        body: text, idempotencyKey: `comment-${text.replace(" ", "-")}`, path: "index.html", versionId: body.version.id,
      });
    // Two ordered pins followed by three with the same creation time.
    await addSuggestion("First suggestion");
    clock.advance(1);
    await addSuggestion("Second suggestion");
    clock.advance(1);
    await Promise.all(["Third suggestion", "Fourth suggestion", "Fifth suggestion"].map(addSuggestion));
    await localLogin(fixture);
    const url = new URL(body.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const marker = document.getByRole("button", {name: "5 comments here"});
    await expect(marker).toBeInViewport({ratio: 1});
    const bounds = await document.locator("#heading").boundingBox();
    if (bounds === null) throw new Error("Missing the anchor heading");
    expect((await marker.boundingBox())?.x).toBeGreaterThanOrEqual(bounds.x + bounds.width);
    await marker.click();
    const options = document.getByRole("group", {name: "Comments here"});
    await expect(options.getByRole("button")).toHaveCount(5);
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();
    await expect(marker).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(options.getByRole("button", {name: "Comment 1"})).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(options.getByRole("button", {name: "Comment 2"})).toBeFocused();
    await page.keyboard.press("Enter");
    const second = page.getByRole("article").filter({hasText: "Second suggestion"});
    await expect(second).toHaveAttribute("aria-current", "true");
    await second.getByRole("button", {name: "Resolve"}).click();
    const remaining = document.getByRole("button", {name: "4 comments here"});
    await expect(remaining).toBeVisible();
    await page.getByRole("button", {name: "Close inspector"}).click();
    await page.getByRole("button", {name: "Collapse artifact catalog"}).click();
    await page.setViewportSize({width: 720, height: 500});
    await remaining.click();
    await expect(options.getByRole("button")).toHaveCount(4);
    await expect(options.getByRole("button", {name: "Comment 2"})).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.setViewportSize({width: 1280, height: 720});
    await page.getByRole("button", {name: "Open inspector"}).click();
    await page.getByRole("combobox", {name: "Comment filter"}).selectOption("resolved");
    await second.getByRole("button", {name: "Reopen"}).click();
    await expect(marker).toBeVisible();
    await page.getByRole("button", {name: "Interact mode"}).click();
    await marker.click();
    await options.getByRole("button", {name: "Comment 1"}).click();
    await expect(page.getByRole("article").filter({hasText: "First suggestion"})).toHaveAttribute("aria-current", "true");

    // The simultaneous suggestions must keep their numbers across reloads.
    const third = page.getByRole("article").filter({
      has: page.getByRole("button", {name: /3.*Estuary/u}),
    });
    const text = await third.getByText(/^(Third|Fourth|Fifth) suggestion$/u).innerText();
    await page.reload();
    await marker.click();
    await options.getByRole("button", {name: "Comment 3"}).click();
    await expect(third).toHaveAttribute("aria-current", "true");
    await expect(third).toContainText(text);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-015-B: tapping a lower illustration leaves the target above its phone editor and saves the draft for reselection", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "selection-phone-lower",
    });
    await page.goto(new URL("/review", body.links.review).href);
    await page.getByRole("button", {name: "Use light theme"}).click();
    await expect(page.getByRole("button", {name: "Use dark theme"})).toBeVisible();
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(body.links.review);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const illustration = document.getByRole("img", {name: "Inlet"});
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    await illustration.tap();
    await expect(page.getByRole("list", {name: "Selected targets"})).toHaveText("Inlet");
    await field.fill("Increase contrast on the map.");
    await expect(illustration).toBeInViewport({ratio: 0.98});
    const bounds = await illustration.boundingBox();
    if (bounds === null) throw new Error("Missing the lower illustration");
    expect((await page.getByRole("complementary", {name: "Comments"}).boundingBox())?.y)
      .toBeGreaterThanOrEqual(bounds.y + bounds.height - 1);
    await page.getByRole("button", {name: "Cancel"}).tap();
    await expect(field).toBeHidden();
    await illustration.tap();
    await expect(field).toHaveValue("Increase contrast on the map.");
    const addTarget = page.getByRole("button", {name: "Add target"});
    // Account for Safari's bars on a short phone. Neither end of the
    // draft should require scrolling before a second target is added.
    await page.setViewportSize({width: 375, height: 564});
    await expect(illustration).toBeInViewport({ratio: 0.98});
    await expect(addTarget).toBeInViewport({ratio: 1});
    await expect(page.getByRole("button", {name: "Post comment"})).toBeInViewport({ratio: 1});
    await expect(page.getByRole("button", {name: "Discard"})).toBeInViewport({ratio: 1});
    await addTarget.tap();
    await document.locator("#paragraph").tap();
    await expect(page.getByRole("list", {name: "Selected targets"}).getByRole("listitem")).toHaveCount(2);
    const checkDraft = async (width: number, height: number): Promise<void> => {
      await page.setViewportSize({width, height});
      await expect(field).toHaveValue("Increase contrast on the map.");
      await expect(addTarget).toBeInViewport({ratio: 1});
      await expect(page.getByRole("button", {name: "Post comment"})).toBeInViewport({ratio: 1});
    };
    await checkDraft(375, 564);
    await checkDraft(568, 320);
    // With text entered, Post becomes enabled and Discard appears just
    // below the second target. Exercise both in the smallest layout.
    const accessibility = await new AxeBuilder({page}).include(".as-selection")
      .withRules(["color-contrast", "target-size"]).analyze();
    expect(accessibility.violations).toEqual([]);
    await checkDraft(844, 390);
    await page.getByRole("button", {name: "Discard"}).tap();
    await expect(page.getByRole("complementary", {name: "Comments"})).toBeHidden();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-B CMT-015-F: rotating a phone keeps the active draft beside the selected file", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "selection-rotate",
    });
    const url = new URL(body.links.review);
    url.searchParams.delete("view");
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(url.href);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    const addTarget = page.getByRole("button", {name: "Add target"});
    const post = page.getByRole("button", {name: "Post comment"});
    await document.locator("#heading").tap();
    await field.fill("Move the title closer to the map.");
    await page.setViewportSize({width: 844, height: 390});
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Move the title closer to the map.");
    await expect(document.locator("#heading")).toBeInViewport({ratio: 1});
    await expect(addTarget).toBeInViewport({ratio: 1});
    await expect(post).toBeInViewport({ratio: 1});

    await addTarget.tap();
    const illustration = document.getByRole("img", {name: "Inlet"});
    await illustration.tap();
    await expect(page.getByRole("list", {name: "Selected targets"}).getByRole("listitem")).toHaveCount(2);
    await page.setViewportSize({width: 568, height: 320});
    await expect(illustration).toBeInViewport({ratio: 0.98});
    await expect(field).toHaveValue("Move the title closer to the map.");
    await expect(addTarget).toBeInViewport({ratio: 1});
    await expect(post).toBeInViewport({ratio: 1});
    await page.setViewportSize({width: 390, height: 844});
    await expect(field).toHaveValue("Move the title closer to the map.");
    // A large tablet docks both panels in landscape. Keep the same editor
    // mounted and focused as it moves from drawer to dock and back.
    const catalog = page.getByRole("complementary", {name: "Artifact catalog"});
    await page.setViewportSize({width: 1194, height: 834});
    await expect(catalog).toBeVisible();
    await expect(field).toBeFocused();
    await page.setViewportSize({width: 834, height: 1194});
    await expect(catalog).toBeHidden();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Move the title closer to the map.");
    await page.getByRole("button", {name: "Discard"}).tap();
    await expect(field).toBeHidden();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-B DRF-001-F: separate drafts for textless parts of an illustration", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  const content = `<!doctype html><html lang="en"><h1>Harbor</h1>
    <svg viewBox="0 0 300 140" width="300" role="img" aria-label="Boat positions">
      <circle cx="60" cy="60" r="42" fill="green"/>
      <circle cx="200" cy="60" r="42" fill="teal"/>
    </svg>
  </html>`;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content, idempotencyKey: "selection-distinct-parts",
    });
    await page.goto(body.links.review);
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const boats = document.locator("circle");
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    await boats.first().tap();
    await expect(page.getByRole("list", {name: "Selected targets"})).toHaveText("Boat positions");
    await field.fill("Move the first boat north.");
    await page.getByRole("button", {name: "Cancel"}).tap();
    await boats.last().tap();
    await expect(field).toHaveValue("");
    await field.fill("The second boat needs a label.");
    await page.getByRole("button", {name: "Cancel"}).tap();
    page.on("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await boats.first().tap();
    await expect(field).toHaveValue("Move the first boat north.");
    await page.getByRole("button", {name: "Discard"}).tap();
    await boats.last().tap();
    await expect(field).toHaveValue("The second boat needs a label.");
    await page.getByRole("button", {name: "Post comment"}).tap();
    const comments = page.getByRole("button", {name: "Comments 1 open"});
    await expect(comments).toHaveAttribute("aria-expanded", "false");
    await comments.tap();
    await expect(page.getByRole("article").filter({hasText: "The second boat needs a label."})).toBeVisible();
    const threads = await listThreadsOverApi(fixture, body.artifact.id);
    expect(threads).toHaveLength(1);
    // A private draft position must never be promoted into a pin or submitted as metadata.
    expect(threads[0]?.anchor).toEqual({htmlAnchor: null, originalText: "[element: Boat positions]"});
    await expect(page.getByRole("article").getByText("Boat positions", {exact: true})).toBeVisible();
    await comments.tap();
    await document.getByRole("heading", {name: "Harbor"}).tap();
    await page.getByRole("button", {name: "Add target"}).tap();
    await boats.first().tap();
    await expect(page.getByRole("list", {name: "Selected targets"}).getByRole("listitem")).toHaveCount(2);
    await field.fill("Link the two places.");
    await page.getByRole("button", {name: "Post comment"}).tap();
    await expect(field).toHaveCount(0);
    const stored = await listThreadsOverApi(fixture, body.artifact.id);
    expect(stored).toHaveLength(2);
    const linked = stored.find((thread) => thread.body === "Link the two places.");
    expect(linked?.anchor).toMatchObject({
      htmlAdditionalTargets: [{text: "[element: Boat positions]"}],
      originalText: "Harbor",
    });
    expect(JSON.stringify(linked?.anchor)).not.toContain("draftPosition");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DRF-001-B CMT-003-F: a failed pin stays with its version and a slow retry cannot replace another discussion", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    const first = (await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: sample, idempotencyKey: "selection-version-first",
    })).body;
    const second = (await publishVersion(fixture.server, fixture.installation, {
      artifactId: first.artifact.id, content: sample.replace("Inlet", "Cove"),
      expectedCurrentVersionId: first.version.id, idempotencyKey: "selection-version-second",
    })).body;
    await createThreadOverApi(fixture, {
      artifactId: first.artifact.id, body: "Only on the first version", idempotencyKey: "selection-version-note",
      versionId: first.version.id,
    });
    await localLogin(fixture);
    const url = new URL(second.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    const heading = page.frameLocator(".as-artifact-frame").frameLocator("iframe").locator("#heading");
    const field = page.getByRole("textbox", {name: "Comment on selection"});
    const post = page.getByRole("button", {name: "Post comment"});
    const endpoint = "**/api/v1/artifacts/*/versions/*/comments?*";
    let rejected = false;
    await page.route(endpoint, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (!rejected) {
        rejected = true;
        return route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Busy."}}});
      }
      started.resolve();
      await gate.promise;
      return route.continue();
    });
    const view = async (version: 1 | 2) => {
      await page.getByRole("button", {name: /View history for v/u}).click();
      await page.getByRole("button", {name: new RegExp(`^Version ${version}`, "u")}).click();
      await page.getByRole("tab", {name: /Comments/u}).click();
      await expect(page.getByRole("button", {name: new RegExp(`View history for v${version}`, "u")})).toBeVisible();
    };
    await heading.click();
    await field.fill("Only on the second version");
    await post.click();
    await expect(page.getByRole("alert")).toContainText("Busy.");
    await view(1);
    await heading.click();
    await expect(field).toHaveValue("");
    await field.fill("Unrelated first version draft");
    await view(2);
    await heading.click();
    await expect(field).toHaveValue("Only on the second version");
    await post.click();
    await started.promise;
    await view(1);
    await heading.click();
    await expect(field).toHaveValue("Unrelated first version draft");
    const completed = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().includes("/comments?"));
    gate.resolve();
    expect((await completed).status()).toBe(201);
    await expect(page.getByRole("article")).toHaveText(/Only on the first version/u);
    await expect(field).toHaveValue("Unrelated first version draft");
    await view(2);
    await expect(page.getByRole("article")).toHaveText(/Only on the second version/u);
    await heading.click();
    await expect(field).toHaveValue("");
    const threads = await listThreadsOverApi(fixture, first.artifact.id);
    expect(threads.filter((thread) => thread.versionId === second.version.id)).toHaveLength(1);
  } finally {
    gate.resolve();
    await stopBrowserFixture(fixture);
  }
});

test("CMT-003-B CMT-003-F: margin pins sit near a centered column, leave neighboring controls usable and group on touch", async ({browser}) => {
  const clock = new MutableClock();
  const fixture = await startBrowserFixture(browser, {clock, hasTouch: true});
  const {page} = fixture;
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content: `<!doctype html><html lang="en"><title>Observations</title>
        <style>body{margin:12px}main{max-width:480px;margin:auto}
        h1{position:relative;margin:40px 0;font:24px/40px system-ui}
        button{position:absolute;left:100%;top:0;height:40px;width:70px}
        @media(max-width:620px){button{display:none}}</style>
        <main><h1 id="first">Pools</h1><h1 id="last">Birds<button onclick="this.textContent='Counted'">Count</button></h1></main></html>`,
      idempotencyKey: "margin-group-touch-and-columns",
    });
    const add = (index: number, target = "first") => createThreadOverApi(fixture, {
      artifactId: body.artifact.id, body: `Field observation ${index}`,
      anchor: {htmlAnchor: {selector: `#${target}`, tagName: "H1"}, originalText: target === "first" ? "Pools" : "Birds"},
      idempotencyKey: `margin-touch-annotation-${index}`, path: "index.html", versionId: body.version.id,
    });
    await Promise.all([1, 2, 3, 4, 5].map((i) => add(i)));
    clock.advance(1);
    await add(6, "last");
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto(body.links.review);
    await page.getByRole("button", {name: "Interact mode"}).tap();
    const doc = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    const pins = doc.getByRole("button", {name: "5 comments here"});
    await expect(pins).toBeInViewport({ratio: 1});
    const column = await doc.locator("#first").boundingBox();
    const group = await pins.boundingBox();
    if (column === null || group === null) throw new Error("Missing column or comment control");
    expect(group.x - column.x - column.width).toBeGreaterThan(0);
    expect(group.x - column.x - column.width).toBeLessThan(36);
    await doc.getByRole("button", {name: "Count", exact: true}).tap();
    await expect(doc.getByRole("button", {name: "Counted"})).toBeVisible();
    await page.setViewportSize({width: 320, height: 656});
    await expect(pins).toBeInViewport({ratio: 1});
    await expect.poll(async () => (await pins.boundingBox())?.width).toBeLessThanOrEqual(12);
    await pins.tap();
    const menu = doc.getByRole("group", {name: "Comments here"});
    await expect(menu.getByRole("button")).toHaveCount(5);
    await menu.getByRole("button", {name: "Comment 1", exact: true}).tap();
    const active = page.getByRole("article").and(page.locator('[aria-current="true"]'));
    await expect(active).toHaveCount(1);
    await active.getByRole("button", {name: "Resolve"}).tap();
    await page.getByRole("button", {name: "Close comments"}).tap();
    const remaining = doc.getByRole("button", {name: "4 comments here"});
    await remaining.focus();
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("button")).toHaveCount(4);
    await expect(menu.getByRole("button", {name: "Comment 1", exact: true})).toHaveCount(0);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
