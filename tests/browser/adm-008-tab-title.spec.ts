import {expect, test} from "@playwright/test";

import {z} from "zod";

import {publishNew} from "../support/publishing.js";
import {apiHeaders} from "../support/runtime-harness.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";

test("ADM-008-B: the browser tab names the open artifact and its project, follows a new selection, and names only the project when none is open", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Tide page</title><h1>Tide survey</h1>",
      idempotencyKey: "tab-title-first-artifact",
      name: "Tide survey",
    });
    await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Harbour page</title><h1>Harbour notes</h1>",
      idempotencyKey: "tab-title-second-artifact",
      name: "Harbour notes",
    });
    const created = await fetch(`${fixture.server.baseUrl}/api/v1/projects`, {
      body: JSON.stringify({name: "Field notes"}),
      headers: apiHeaders(fixture.installation, "tab-title-empty-project"),
      method: "POST",
    });
    expect(created.status).toBe(201);
    const emptyProject = z.object({project: z.object({id: z.string()})}).parse(await created.json()).project;
    await localLogin(fixture);
    await expect(page.getByRole("heading", {exact: true, name: "Harbour notes"})).toBeVisible();
    await expect(page).toHaveTitle("Harbour notes · Default — Artifact Server");
    const rail = page.getByRole("complementary", {name: "Artifact catalog"});
    await rail.getByRole("button", {name: /Tide survey/u}).click();
    await expect(page).toHaveTitle("Tide survey · Default — Artifact Server");
    await rail.getByRole("button", {name: /Harbour notes/u}).click();
    await expect(page).toHaveTitle("Harbour notes · Default — Artifact Server");
    await page.goto(`${fixture.server.baseUrl}/review?project=${emptyProject.id}`);
    await expect(page.getByRole("button", {name: "Current project: Field notes"})).toBeVisible();
    await expect(page).toHaveTitle("Field notes — Artifact Server");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("ADM-008-F: artifact content cannot set the tab title, names stay literal, and an unknown project keeps the product title", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const name = `<em>Draft</em> & "plan"`;
    const published = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Spoofed tab</title><script>document.title = 'Spoofed by script'</script><h1>Loaded preview</h1>",
      idempotencyKey: "tab-title-hostile-artifact",
      name,
    });
    await localLogin(fixture);
    const url = new URL(published.body.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByRole("heading", {name: "Loaded preview"})).toBeVisible();
    await expect(page).toHaveTitle(`${name} · Default — Artifact Server`);
    await page.goto(`${fixture.server.baseUrl}/review?project=prj_unknown`);
    await expect(page.getByRole("heading", {name: "Project unavailable"})).toBeVisible();
    await expect(page).toHaveTitle("Artifact Server");
  } finally {
    await stopBrowserFixture(fixture);
  }
});
