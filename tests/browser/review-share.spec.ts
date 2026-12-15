import {expect, test} from "@playwright/test";

import {publishNew, publishVersion} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

const nestedPath = `field notes/estuaries/${"tidal-".repeat(16)}map 1.html`;

test("CMT-017-B CMT-017-F PRV-006-B AUTH-036-B: recipients open the shared file, current release and raw entry with the right access", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, context, server} = fixture;
  try {
    const first = await publishFiles(fixture, [
      htmlFile("index.html", "Original entry"), htmlFile(nestedPath, "Nested first map"),
    ], {access: "public_link", mode: "interact"});
    const second = await publishFiles(fixture, [htmlFile("index.html", "Current entry")], {previous: first});
    await createThreadOverApi(fixture, {
      artifactId: first.artifact.id, body: "First version discussion", idempotencyKey: "share-prior-version-discussion",
      path: nestedPath, versionId: first.version.id,
    });
    const selected = new URL(first.links.review);
    selected.searchParams.delete("view");
    selected.searchParams.set("path", nestedPath);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: server.baseUrl});
    await page.goto(selected.href);
    await page.getByRole("button", {name: "Share", exact: true}).click();
    const share = page.getByRole("dialog", {name: "Share artifact"});
    await expect(share.getByText(nestedPath)).toBeVisible();
    await expect(share.getByText("Private · index.html")).toBeVisible();
    const openIn = share.getByRole("combobox", {name: "Open in"});
    await expect(openIn).toHaveValue("");
    await expect(openIn.locator("option:checked")).toHaveText("Default (Interact)");
    await openIn.selectOption("annotate");
    const copied = async (name: string, expected: string): Promise<string> => {
      await share.getByRole("button", {name}).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
      return page.evaluate(() => navigator.clipboard.readText());
    };
    const link = new URL(first.links.review);
    link.searchParams.set("path", nestedPath);
    link.searchParams.set("mode", "annotate");
    const review = await copied("Copy Review link", link.href);
    const latest = await copied("Copy latest link", first.links.artifact);
    const raw = await copied("Copy raw link", first.links.version);
    await share.getByRole("button", {name: "Review with an agent"}).click();
    const prompt = await share.getByRole("textbox", {name: "Review prompt"}).inputValue();
    expect(prompt).toContain(nestedPath);
    expect(prompt).toContain(review);
    expect(prompt).toContain("Raw version access: authorized session required");
    expect(prompt).toContain("Latest release: v2, public link");
    expect(prompt).not.toContain(fixture.installation.apiToken);
    expect(prompt).not.toContain("bootstrap");
    await copied("Copy review prompt", prompt);
    await copied("Copy local connection command", "artifactserver connect");
    await share.getByRole("button", {name: "Back to Share"}).click();
    await expect(share.getByRole("button", {name: "Review with an agent"})).toBeFocused();
    await page.keyboard.press("Escape");

    const recipient = await context.newPage();
    await recipient.goto(review);
    const content = recipient.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(content.getByRole("heading", {name: "Nested first map"})).toBeVisible();
    await expect(recipient.getByRole("button", {name: "Annotate mode"})).toBeVisible();
    await recipient.getByRole("button", {name: /Comments/u}).click();
    await expect(recipient.getByText("First version discussion")).toBeVisible();
    await recipient.goto(latest);
    await expect(recipient).toHaveURL(second.links.version);
    await expect(recipient.getByRole("heading")).toHaveText("Current entry");
    await recipient.goto(`${server.baseUrl}/review/${first.artifact.id}`);
    await expect(recipient).toHaveURL(second.links.version);
    expect((await recipient.goto(raw))?.status()).toBe(401);
    await expect(recipient.locator("body")).not.toContainText("Original entry");
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("button", {name: "Open raw artifact"}).click(),
    ]);
    await expect(opened.getByRole("heading")).toHaveText("Original entry");
    await recipient.goto(raw);
    await expect(recipient.getByRole("heading")).toHaveText("Original entry");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-017-F PRV-006-B: clipboard denial on a narrow phone selects the complete address and preserves the requested mode", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, context, server} = fixture;
  try {
    const first = await publishFiles(fixture, [
      htmlFile("index.html", "Guide"), htmlFile(nestedPath, "Trail report"),
    ]);
    await context.grantPermissions([], {origin: server.baseUrl});
    await page.setViewportSize({width: 320, height: 568});
    const url = new URL(first.links.review);
    url.searchParams.set("path", nestedPath);
    await page.goto(url.href);
    const trigger = page.getByRole("button", {name: "Share", exact: true});
    await trigger.tap();
    const share = page.getByRole("dialog", {name: "Share artifact"});
    await expect(share).toBeInViewport({ratio: 0.99});
    await expect.poll(() => share.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await share.getByRole("combobox", {name: "Open in"}).selectOption("interact");
    url.searchParams.set("mode", "interact");
    const address = share.getByRole("textbox", {name: "Review link"});
    await expect(address).toHaveValue(url.href);
    await share.getByRole("button", {name: "Copy Review link"}).tap();
    await expect(share.getByRole("alert")).toContainText("Clipboard unavailable");
    await expect(address).toBeFocused();
    expect(await address.evaluate((field: HTMLInputElement) =>
      field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0))).toBe(url.href);
    await expect(share.getByRole("button", {name: "Copied"})).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.goto(url.href);
    await expect(page.getByRole("button", {name: "Interact mode"})).toBeVisible();
    await trigger.tap();
    await expect(share.getByRole("combobox", {name: "Open in"})).toHaveValue("interact");
    await expect(address).toHaveValue(url.href);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: server.baseUrl});
    await share.getByRole("button", {name: "Copy Review link"}).tap();
    await expect(share.getByRole("button", {name: "Copied"})).toBeVisible();
    await expect(share.getByRole("alert")).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url.href);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("AUTH-004-B AUTH-004-F CMT-017-F: access follows the release, recovers a real conflict and requires new consent", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server, installation} = fixture;
  try {
    const {body: first} = await publishNew(server, installation, {
      accessSetting: "account_required", content: "<h1>First</h1>", idempotencyKey: "share-conflict-first",
    });
    const next = async (versionId: string, content: string) =>
      (await publishVersion(server, installation, {
        artifactId: first.artifact.id, content: `<h1>${content}</h1>`,
        expectedCurrentVersionId: versionId, idempotencyKey: `share-conflict-${content}`,
      })).body;
    const second = await next(first.version.id, "Second");
    await localLogin(fixture);
    const url = new URL(first.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    await page.getByRole("button", {name: "Share", exact: true}).click();
    const share = page.getByRole("dialog", {name: "Share artifact"});
    const manage = share.getByRole("button", {name: "Manage access"});
    const publish = share.getByRole("radio", {name: /Public link/u});
    const members = share.getByRole("radio", {name: /Signed-in members/u});
    const save = share.getByRole("button", {name: /Save access for/u});
    const latest = share.getByRole("textbox", {name: "latest link"});
    await expect(share.getByText(/only while the release is public/u)).toBeVisible();
    expect((await page.request.get(await latest.inputValue())).status()).toBe(401);
    await manage.click();
    await expect(share.getByText(/You’re viewing v1/u)).toBeVisible();
    await expect(share.getByRole("heading", {name: "Current release · v2"})).toBeVisible();
    await publish.check();
    await share.getByRole("button", {name: "Cancel"}).click();
    await expect(manage).toBeFocused();
    await manage.click();
    await expect(members).toBeChecked();
    await publish.check();
    const third = await next(second.version.id, "Third");
    const artifactRoute = `**/api/v1/artifacts/${first.artifact.id}?projectId=*`;
    await page.route(artifactRoute, (route) => route.fulfill({
      status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Busy."}},
    }), {times: 1});
    const conflict = page.waitForResponse((response) =>
      response.request().method() === "PATCH" && response.url().includes("/access?"));
    await save.click();
    const response = await conflict;
    expect(response.status()).toBe(409);
    const warning = share.getByRole("alert");
    await expect(warning).toContainText("The current release could not be refreshed.");
    const message = await response.text();
    const conflictText = (await warning.locator("p").first().innerText()).trim();
    expect(conflictText).not.toBe("");
    expect(message).toContain(conflictText);
    await expect(save).toBeDisabled();
    await expect(publish).toBeDisabled();
    await share.getByRole("button", {name: "Refresh release"}).click();
    await expect(share.getByRole("heading", {name: "Current release · v3"})).toBeVisible();
    await expect(warning).toContainText(conflictText);
    await expect(members).toBeChecked();
    await expect(save).toHaveText("Save access for v3");
    await expect(save).toBeDisabled();
    expect((await fetch(first.links.artifact)).status).toBe(401);
    await publish.check();
    await save.click();
    await expect(share.getByRole("heading", {name: "Review version 1"})).toBeVisible();
    await expect(share.getByText(/now v3/u)).toBeVisible();
    await expect(share.getByRole("textbox", {name: "raw link"})).toHaveValue(first.links.version);
    const redirect = await fetch(first.links.artifact, {redirect: "manual"});
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe(third.links.version);
    await manage.click();
    await members.check();
    await expect(share.getByText(/cannot be recalled/u)).toBeVisible();
    await save.click();
    await expect(share.getByText(/only while the release is public/u)).toBeVisible();
    expect((await fetch(first.links.artifact)).status).toBe(401);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(first.version.id, "u"));
    await page.getByRole("tab", {name: "History"}).click();
    await expect(page.getByRole("button", {name: /^Version 3/u})).toHaveText(/current/u);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-017-B CMT-017-F: keyboard focus stays in Share until the user closes it", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server, installation} = fixture;
  try {
    const {body} = await publishNew(server, installation, {
      accessSetting: "account_required", content: "<h1>Keyboard review</h1>", idempotencyKey: "share-keyboard-modal",
    });
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(body.links.review);
    const trigger = page.getByRole("button", {name: "Share", exact: true});
    await expect(trigger).toBeEnabled();
    await trigger.press("Enter");
    const share = page.getByRole("dialog", {name: "Share artifact"});
    const close = share.getByRole("button", {name: "Close Share"});
    const agents = share.getByRole("button", {name: "Review with an agent"});
    await agents.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(agents).toBeFocused();

    await share.getByRole("button", {name: "Manage access"}).press("Enter");
    const choice = share.getByRole("radio", {name: /Public link/u});
    await choice.press("Space");
    const save = share.getByRole("button", {name: "Save access for v1"});
    await expect(save).toBeEnabled();
    await save.press("Tab");
    await expect(share.getByRole("button", {name: "Back to Share"})).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(save).toBeFocused();
    await expect(choice).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(share).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect((await page.request.get(body.links.artifact)).status()).toBe(401);

    await trigger.press("Enter");
    await close.press("Enter");
    await expect(share).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await stopBrowserFixture(fixture);
  }
});
