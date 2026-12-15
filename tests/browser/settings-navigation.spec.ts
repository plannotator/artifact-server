import {expect, test} from "@playwright/test";

import {Redacted} from "effect";

import {browserLoginKinds, privateTeamBrowserAccess} from "../../src/core/browser-access.js";
import {createOidcIdentityProvider} from "../../src/identity/oidc-identity-provider.js";
import {
  createTestInstallation,
  removeTestInstallation,
  reserveLoopbackPort,
  startTestServer,
} from "../support/runtime-harness.js";
import {startStubOidcProvider} from "../support/stub-oidc-provider.js";
import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

test("ADM-006-B: navigating narrow Settings preserves the exact project, earlier version, mode and nested file", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page, server} = fixture;
  try {
    const path = "observations/朝の記録 02.html";
    const first = await publishFiles(fixture, [htmlFile("index.html", "Survey"), htmlFile(path, "Low tide")]);
    await publishFiles(fixture, [htmlFile("index.html", "Later survey")], {previous: first});
    await page.setViewportSize({width: 320, height: 640});
    const link = new URL(first.links.review);
    link.searchParams.delete("view");
    link.searchParams.set("path", path);
    link.searchParams.set("mode", "interact");
    await page.goto(link.href);
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByRole("heading", {name: "Low tide"})).toBeVisible();
    const exactAddress = page.url();
    await page.getByRole("button", {name: "Open artifact catalog"}).tap();
    await page.getByRole("link", {name: "Open settings"}).tap();
    const back = page.getByRole("link", {name: "Back to review"});
    await expect(back).toHaveAccessibleDescription(`v1 · ${path}`);
    const picker = page.getByRole("combobox", {name: "Settings section"});
    const select = async (section: string) => {
      const href = `/review/settings/${section}`;
      await picker.selectOption(href);
      await expect(page).toHaveURL(server.baseUrl + href);
      await expect(picker).toHaveValue(href);
      await expect(back).toBeInViewport({ratio: 1});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    };
    await select("projects");
    const row = page.getByRole("row").filter({hasText: "prj_default"});
    await expect(row.getByRole("link", {name: "Open artifacts"})).toBeInViewport({ratio: 1});
    await expect(row.getByRole("link", {name: "Settings", exact: true})).toBeInViewport({ratio: 1});
    await select("members");
    await select("public-links");
    await select("api-keys");
    await select("mcp");
    await select("webmcp");
    await page.goBack();
    await expect(picker).toHaveValue("/review/settings/mcp");
    await page.reload();
    await expect(picker).toHaveValue("/review/settings/mcp");
    await expect(back).toHaveAccessibleDescription(`v1 · ${path}`);
    await back.tap();
    await expect(page).toHaveURL(exactAddress);
    await expect(preview.getByRole("heading", {name: "Low tide"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-006-F: invalid returns, missing routes and a failed sign out leave a way back", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server} = fixture;
  try {
    const settings = `${server.baseUrl}/review/settings`;
    const back = page.getByRole("link", {name: "Back to review"});
    await page.goto(`${settings}/missing`);
    await expect(page.getByRole("heading", {name: "Page not found"})).toBeVisible();
    await expect(back).toHaveAttribute("href", "/review");
    await page.goto(`${settings}/projects/prj_missing`);
    await expect(page.getByRole("heading", {name: "Project not found"})).toBeVisible();
    await page.getByRole("link", {name: "View projects"}).press("Enter");
    await expect(page.getByRole("heading", {name: "Projects", exact: true})).toBeVisible();
    await page.getByRole("link", {name: "MCP", exact: true}).press("Enter");
    await expect(page.getByRole("link", {name: "MCP", exact: true})).toHaveAttribute("aria-current", "page");
    const project = await publishFiles(fixture, [htmlFile("index.html", "Bay")]);
    await page.goto(project.links.review);
    await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "Bay"})).toBeVisible();
    await page.goto(`${settings}/projects`);
    await expect(back).toHaveAccessibleDescription("v1 · index.html");
    const saved = await page.evaluate(() => sessionStorage.getItem("artifact-review-return-url"));
    if (saved === null) throw new Error("Missing saved address");
    await page.evaluate((value) => {
      sessionStorage.setItem("artifact-review-return-url", value.replace("/review?", "/review/settings?"));
    }, saved);
    await page.reload();
    await expect(back).toHaveAttribute("href", "/review");
    await page.evaluate((value) => sessionStorage.setItem("artifact-review-return-url", value), saved);
    await page.reload();
    await page.route("**/api/v1/session/logout", (route) =>
      route.fulfill({json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Busy"}}, status: 503}), {times: 1});
    const signOut = page.getByRole("button", {name: "Sign out"});
    await signOut.click();
    await expect(page.getByRole("alert")).toContainText("Couldn’t confirm sign out");
    await expect(back).toHaveAccessibleDescription("v1 · index.html");
    await signOut.click();
    await page.waitForURL(/\/review(?:[?#]|$)/u);
    await expect(page.getByRole("link", {name: "Open settings"})).toBeVisible();
    await expect(page).not.toHaveURL(/view=focus/u);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-006-F: a team member cannot inherit an administrator’s navigation or reopen a restricted section", async ({browser}) => {
  const installation = await createTestInstallation();
  const clientSecret = crypto.randomUUID();
  const provider = await startStubOidcProvider({clientSecret});
  const port = await reserveLoopbackPort();
  const applicationOrigin = `http://127.0.0.1:${port}`;
  const server = await startTestServer(installation, {
    applicationOrigin,
    browserAccess: privateTeamBrowserAccess(browserLoginKinds.oidc),
    interactiveIdentityProvider: createOidcIdentityProvider({
      applicationOrigin,
      clientId: provider.clientId,
      clientSecret: Redacted.make(clientSecret, {label: "oidc-client-secret"}),
      issuer: provider.issuer,
      scopes: "openid email profile",
    }),
    port,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const record = await publishFiles({context, installation, page, server}, [htmlFile("index.html", "Visit")]);
    const members = `${server.baseUrl}/review/settings/members`;
    const login = page.getByRole("link", {name: "Sign in", exact: true});
    const logout = page.getByRole("button", {name: "Sign out"});
    const back = page.getByRole("link", {name: "Back to review"});
    const email = "visitor@example.test";
    provider.claims.emailVerified = true;
    await page.goto(record.links.review);
    await login.click();
    await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "Visit"})).toBeVisible();
    await page.goto(members);
    await expect(back).toHaveAccessibleDescription("v1 · index.html");
    await page.getByRole("button", {name: "Admit member"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Display name").fill("Visitor");
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByRole("button", {name: "Admit member"}).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("row").filter({hasText: email})).toHaveCount(1);
    await logout.click();
    await expect(login).toBeVisible();
    provider.claims.email = email;
    provider.claims.subject = "guest-session";
    await page.goto(members);
    await login.click();
    await expect(page.getByRole("heading", {name: "Administrator permission required"})).toBeVisible();
    await expect(back).toHaveAttribute("href", "/review");
    const nav = page.getByRole("navigation", {name: "Settings"});
    await expect(nav.getByRole("link", {name: "Members"})).toHaveCount(0);
    await expect(nav.getByRole("link", {name: "Public links"})).toHaveCount(0);
    await expect(nav.getByRole("link", {name: "API keys"})).toBeVisible();
    await page.setViewportSize({width: 320, height: 640});
    const picker = nav.getByRole("combobox");
    await expect(picker.locator("option")).toHaveText(["Choose a section", "Projects", "API keys", "MCP", "WebMCP"]);
    await page.goto(`${server.baseUrl}/review/settings/public-links`);
    await expect(page.getByRole("heading", {name: "Administrator permission required"})).toBeVisible();
    await logout.click();
    await expect(login).toBeVisible();
  } finally {
    await context.close();
    await server.stop();
    await provider.stop();
    await removeTestInstallation(installation);
  }
});

test("ADM-001-B ADM-006-F: Review works without Settings assets and a reload recovers the requested section", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page, server} = fixture;
  try {
    const guide = await publishFiles(fixture, [htmlFile("index.html", "East bay")]);
    const requested: string[] = [];
    const settingsScript = /\/assets\/review-settings-[^/]+\.js$/u;
    await page.route(settingsScript, async (route) => {
      requested.push(route.request().url());
      await route.abort("failed");
    });
    await page.goto(guide.links.review);
    await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "East bay"})).toBeVisible();
    const original = page.url();
    expect(requested).toHaveLength(0);

    const section = `${server.baseUrl}/review/settings/members`;
    await page.setViewportSize({width: 320, height: 640});
    await page.goto(section);
    await expect(page.getByRole("heading", {name: "Settings unavailable"})).toBeVisible();
    expect(requested).toHaveLength(1);
    const back = page.getByRole("link", {name: "Back to review"});
    await expect(back).toHaveAttribute("href", original.slice(server.baseUrl.length));
    await expect(back).toBeInViewport({ratio: 1});
    await page.unroute(settingsScript);
    await page.getByRole("button", {name: "Reload settings"}).press("Enter");
    await expect(page.getByRole("combobox", {name: "Settings section"})).toHaveValue("/review/settings/members");
    await expect(page).toHaveURL(section);
    await back.click();
    await expect(page).toHaveURL(original);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-006-B ADM-006-F: narrow connection instructions stay readable and copy exactly with a manual fallback", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {context, page, server} = fixture;
  try {
    await page.setViewportSize({width: 320, height: 640});
    await context.grantPermissions([], {origin: server.baseUrl});
    await page.goto(`${server.baseUrl}/review/settings/mcp`);
    const install = "npx skills add plannotator/artifact-server";
    const address = `${server.baseUrl}/mcp`;
    const values = ["artifactserver connect", address, "artifactserver doctor", install];
    await Promise.all(values.map(async (value) => {
      const command = page.getByText(value, {exact: true});
      await expect(command).toBeVisible();
      expect(await command.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }));
    const copy = page.getByRole("button", {name: "Copy skill installation command"});
    await copy.press("Enter");
    const warning = page.getByRole("alert").filter({hasText: "Clipboard unavailable"});
    await expect(warning).toBeInViewport({ratio: 1});
    await expect(copy).toBeFocused();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(install);

    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: server.baseUrl});
    await copy.tap();
    await expect(page.getByRole("button", {name: "Copied skill installation command"})).toBeVisible();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(install);
    await expect(warning).toHaveCount(0);
    await page.getByRole("button", {name: "Copy MCP server address"}).press("Enter");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(address);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
