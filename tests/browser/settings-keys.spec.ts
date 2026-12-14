import {expect, test, type Page} from "@playwright/test";
import {z} from "zod";

import {ApiClient} from "../support/agent-dispatch.js";
import {setMemberStatusInStorage} from "../support/member-session.js";
import {publishNew} from "../support/publishing.js";
import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

// Real, disposable credentials are visible during these checks. Do not record them.
test.use({screenshot: "off", trace: "off", video: "off"});

const keyMetadata = z.object({
  authorizedByPrincipalId: z.string(),
  capabilities: z.array(z.string()),
  expiresAt: z.string(),
  id: z.string(),
  name: z.string(),
  principalId: z.string(),
  principalKind: z.string(),
  revokedAt: z.string().nullable(),
  rotatedFromId: z.string().nullable(),
});

async function listKeys(page: Page, baseUrl: string) {
  const response = await page.request.get(`${baseUrl}/api/v1/api-keys`);
  expect(response.ok()).toBe(true);
  return z.object({apiKeys: z.array(keyMetadata)}).parse(await response.json()).apiKeys;
}

async function addMember(page: Page, baseUrl: string) {
  await page.goto(`${baseUrl}/review/settings/members`);
  await page.getByRole("button", {name: "Admit member"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Display name").fill("Survey analyst");
  await dialog.getByLabel("Email").fill("analyst@example.test");
  await dialog.getByRole("button", {name: "Admit member"}).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", {name: "API keys"}).click();
  await page.getByRole("button", {name: "Issue API key"}).click();
  return dialog.getByLabel("Owner").selectOption({label: "Survey analyst · analyst@example.test"});
}

test("ADM-004-B ADM-004-F: key permissions and the owner match the confirmation and the server in local time", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {timezoneId: "America/New_York", hasTouch: true});
  const {page, server} = fixture;
  try {
    const [member] = await addMember(page, server.baseUrl);
    await page.setViewportSize({width: 320, height: 660});
    const dialog = page.getByRole("dialog");
    const review = dialog.getByRole("button", {name: "Review key"});
    const name = `Field team ${"north-".repeat(28)}`;
    const expires = dialog.getByLabel("Expires at", {exact: true});
    await dialog.getByLabel("Name", {exact: true}).fill(name);
    await expect(dialog.getByRole("checkbox")).toHaveCount(8);
    await expect(dialog.getByRole("checkbox", {checked: true})).toHaveCount(0);
    await expect(review).toBeDisabled();
    await expires.fill("2000-12-01T23:59");
    await expect(dialog.getByRole("alert")).toContainText("future");
    await expect(review).toBeDisabled();
    await expires.fill("2099-08-15T09:30");
    await expect(review).toBeDisabled();
    const pick = (label: RegExp) => dialog.getByRole("checkbox", {name: label}).tap();
    await pick(/Read artifacts/u);
    await pick(/Issue content sessions/u);
    await pick(/Create artifacts/u);
    await pick(/Publish versions/u);
    await pick(/Manage artifacts/u);
    await pick(/Manage projects/u);
    await pick(/Manage comments/u);
    await pick(/Connect agents/u);
    await expect(dialog.getByRole("checkbox", {checked: true})).toHaveCount(8);
    await review.tap();
    await expect(dialog.getByRole("heading", {name: "Review API key"})).toBeFocused();
    await expect(dialog).toContainText("Permissions (8)");
    await expect(dialog).toContainText("analyst@example.test");
    await expect(dialog.locator("time")).toHaveAttribute("datetime", "2099-08-15T13:30:00.000Z");
    expect(await listKeys(page, server.baseUrl)).toHaveLength(0);
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await dialog.getByRole("button", {name: "Edit"}).tap();
    await expect(dialog.getByLabel("Name", {exact: true})).toHaveValue(name);
    await expect(dialog.getByLabel("Owner")).toHaveValue(member ?? "");
    await expect(dialog.getByRole("checkbox", {checked: true})).toHaveCount(8);
    await pick(/Manage projects/u);
    await pick(/Manage artifacts/u);
    await page.setViewportSize({width: 680, height: 338});
    await review.tap();
    await expect(dialog).toContainText("Permissions (6)");
    await expect(dialog.getByText("project:manage", {exact: true})).toHaveCount(0);
    await dialog.getByRole("button", {name: "Issue API key"}).tap();
    await dialog.getByRole("button", {name: "I stored it"}).tap();
    await expect(dialog).toHaveCount(0);
    const keys = await listKeys(page, server.baseUrl);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({name, expiresAt: "2099-08-15T13:30:00.000Z", principalId: member, principalKind: "human"});
    expect(keys[0]?.capabilities.toSorted()).toEqual([
      "agent:connect", "artifact:create", "artifact:publish:any", "artifact:read", "comment:write", "content-session:issue",
    ]);
    const row = page.getByRole("article");
    await expect(row).toContainText("analyst@example.test");
    await expect(row).toContainText(name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(680);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-004-B ADM-004-F: a one-time key survives denied copy, escape and close, with explicit replacement and revocation", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server, context, installation} = fixture;
  try {
    const {body} = await publishNew(server, installation, {
      accessSetting: "account_required", content: "<p>Tide chart</p>", idempotencyKey: "settings-key-proof",
    });
    const readWith = async (credential: string) => {
      const response = await new ApiClient(server, credential).fetch(`/api/v1/artifacts/${body.artifact.id}?projectId=prj_default`);
      return response.status;
    };
    await context.grantPermissions([], {origin: server.baseUrl});
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(`${server.baseUrl}/review/settings/api-keys`);
    await page.getByRole("button", {name: "Issue API key"}).tap();
    const dialog = page.getByRole("dialog");
    const button = (name: string) => dialog.getByRole("button", {name, exact: true});
    await dialog.getByLabel("Name", {exact: true}).fill("Coastal reader");
    await dialog.getByLabel("Expires at", {exact: true}).fill("2099-12-10T12:34");
    await dialog.getByRole("checkbox", {name: /Read artifacts/u}).tap();
    await button("Review key").tap();
    await button("Issue API key").tap();
    await button("Copy API key").tap();
    await expect(dialog.getByRole("status")).toContainText("Copy the selected key manually");
    const secret = dialog.locator("code");
    expect(await secret.evaluate((node) => window.getSelection()?.toString() === node.textContent)).toBe(true);
    const original = await secret.innerText();
    expect(await readWith(original)).toBe(200);
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("alert")).toContainText("Closing hides the secret permanently");
    await button("Close").tap();
    expect(await secret.evaluate((node, expected) => node.textContent === expected, original)).toBe(true);
    await button("I stored it").tap();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate((token) =>
      [document.body.textContent, ...Object.values(localStorage), ...Object.values(sessionStorage)]
        .some((value) => String(value).includes(token)), original)).toBe(false);
    const [initial] = await listKeys(page, server.baseUrl);
    if (initial === undefined) throw new Error("Missing key metadata");
    const live = page.getByRole("article").filter({has: page.getByText("Active", {exact: true})});
    const rotate = live.getByRole("button", {name: "Rotate"});
    await rotate.tap();
    await expect(dialog).toContainText("Coastal reader");
    await button("Cancel").tap();
    expect(await listKeys(page, server.baseUrl)).toHaveLength(1);
    expect(await readWith(original)).toBe(200);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: server.baseUrl});
    await rotate.tap();
    await button("Rotate API key").tap();
    await button("Copy API key").tap();
    await expect(button("Copied")).toBeVisible();
    expect(await secret.evaluate(async (node) => (await navigator.clipboard.readText()) === node.textContent)).toBe(true);
    const replacement = await secret.innerText();
    expect(replacement === original).toBe(false);
    expect(await readWith(original)).toBe(401);
    expect(await readWith(replacement)).toBe(200);
    await button("Close").tap();
    await button("Discard secret").tap();
    await expect(dialog).toHaveCount(0);
    expect((await page.locator("body").innerText()).includes(replacement)).toBe(false);
    const stored = await listKeys(page, server.baseUrl);
    expect(stored).toHaveLength(2);
    expect(stored.find(({id}) => id === initial.id)?.revokedAt).toBeTruthy();
    expect(stored.find(({rotatedFromId}) => rotatedFromId === initial.id)).toMatchObject({
      authorizedByPrincipalId: initial.authorizedByPrincipalId,
      capabilities: initial.capabilities,
      expiresAt: initial.expiresAt,
      name: initial.name,
      principalKind: "service",
      revokedAt: null,
    });
    const revoke = live.getByRole("button", {name: "Revoke"});
    await revoke.tap();
    await expect(dialog).toContainText("Coastal reader");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await readWith(replacement)).toBe(200);
    await revoke.tap();
    await button("Revoke API key").tap();
    await expect(dialog).toHaveCount(0);
    expect(await readWith(replacement)).toBe(401);
    await page.reload();
    await expect(page.getByText("Revoked", {exact: true})).toHaveCount(2);
    await expect(page.getByRole("article").getByRole("button")).toHaveCount(0);
    const listed = await page.locator("body").innerText();
    expect(listed.includes(original) || listed.includes(replacement)).toBe(false);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-004-F: inactive owners cannot receive a key and an expired key cannot be rotated", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server, installation} = fixture;
  try {
    const [member] = await addMember(page, server.baseUrl);
    if (member === undefined) throw new Error("No owner selected");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", {exact: true}).fill("Automation");
    await dialog.getByLabel("Expires at", {exact: true}).fill("2099-01-01T00:00");
    await dialog.getByRole("checkbox", {name: /Read artifacts/u}).click();
    await dialog.getByRole("button", {name: "Review key"}).click();
    setMemberStatusInStorage(installation, member, "inactive");
    await dialog.getByRole("button", {name: "Issue API key"}).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await listKeys(page, server.baseUrl)).toHaveLength(0);
    await dialog.getByRole("button", {name: "Edit"}).click();
    await expect(dialog.getByLabel("Name", {exact: true})).toHaveValue("Automation");
    await expect(dialog.getByLabel("Owner")).toHaveValue(member);
    await expect(dialog.getByRole("checkbox", {checked: true})).toHaveCount(1);
    await page.reload();
    await page.getByRole("button", {name: "Issue API key"}).click();
    await expect(dialog.getByText(/analyst@example.test/u)).toHaveCount(0);
    await dialog.getByLabel("Name", {exact: true}).fill("Read only");
    await dialog.getByLabel("Expires at", {exact: true}).fill("2099-01-01T00:00");
    await dialog.getByRole("checkbox", {name: /Read artifacts/u}).click();
    await dialog.getByRole("button", {name: "Review key"}).click();
    await dialog.getByRole("button", {name: "Issue API key"}).click();
    await dialog.getByRole("button", {name: "I stored it"}).click();
    await page.clock.setFixedTime(new Date("2099-02-01T00:00:00Z"));
    await page.reload();
    const expired = page.getByRole("article").filter({hasText: "Read only"});
    await expect(expired.getByText("Expired", {exact: true})).toBeVisible();
    await expect(expired.getByRole("button", {name: "Rotate"})).toHaveCount(0);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
