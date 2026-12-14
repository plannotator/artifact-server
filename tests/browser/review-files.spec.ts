import {readFile} from "node:fs/promises";
import {expect, test, type Download} from "@playwright/test";
import {unzipSync} from "fflate";

import {
  localLogin, startBrowserFixture, stopBrowserFixture,
} from "./browser-fixture.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

const map = {
  bytes: new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1200"><rect width="1800" height="1200" fill="teal" /></svg>',
  ),
  mediaType: "image/svg+xml",
  path: "maps/inlet.svg",
};

async function bytes(download: Download): Promise<Uint8Array> {
  const path = await download.path();
  if (path === null) throw new Error("Missing browser download.");
  return new Uint8Array(await readFile(path));
}

test("CMT-021-B CMT-021-F PRV-001-B: the selected file and complete archive retain their original paths and bytes", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const files = [
      htmlFile("index.html", "Overview"), map, htmlFile("north/index.html", "North"),
      htmlFile("south/index.html", "South"), htmlFile("about.html", "About"),
      {path: "survey.csv", mediaType: "text/csv", bytes: new TextEncoder().encode("Zone,Count\nCreek,24\n")},
    ];
    const release = await publishFiles(fixture, files);
    await localLogin(fixture);
    const url = new URL(release.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    await page.getByRole("button", {name: "View files · index.html"}).click();
    const list = page.getByRole("list", {name: "Version files"});
    await expect(list.getByText("Entry file", {exact: false})).toHaveCount(1);
    await list.getByRole("button", {name: /maps\/inlet.svg/u}).click();
    const selected = page.getByRole("region", {name: "Selected file"});
    await expect(selected).toContainText(map.path);
    await expect(selected).toContainText(`${map.mediaType} · ${map.bytes.length} B`);
    const image = page.getByRole("img", {name: /maps\/inlet/u});
    await expect(image).toBeVisible();
    const fitted = await image.boundingBox();
    expect(fitted?.width).toBeLessThan(1_800);
    if (fitted === null) throw new Error("Missing fitted image.");
    expect(fitted.width / fitted.height).toBeCloseTo(1.5, 2);
    await page.getByRole("button", {name: "Actual size"}).click();
    await expect(image).toHaveCSS("width", "1800px");
    await expect(image).toHaveCSS("height", "1200px");
    const viewport = page.getByRole("region", {name: "Image preview"});
    await viewport.focus();
    await page.keyboard.press("PageDown");
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await page.getByRole("button", {name: "Fit", exact: true}).click();
    await expect(image).toBeInViewport({ratio: 0.99});

    const [file] = await Promise.all([
      page.waitForEvent("download"),
      selected.getByRole("link", {name: "Download file"}).click(),
    ]);
    expect(file.suggestedFilename()).toBe("inlet.svg");
    expect(await bytes(file)).toEqual(map.bytes);
    const [archive] = await Promise.all([
      page.waitForEvent("download"),
      selected.getByRole("link", {name: /Download version/u}).click(),
    ]);
    expect(archive.suggestedFilename()).toBe("Field guide - version 1.zip");
    const decoded = unzipSync(await bytes(archive));
    expect(Object.keys(decoded).toSorted()).toEqual(files.map((item) => item.path).toSorted());
    for (const item of files) expect(decoded[item.path]).toEqual(item.bytes);
    expect(new URL(page.url()).searchParams.get("path")).toBe(map.path);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("PRV-004-B PRV-004-F: keyboard file search distinguishes 500 nested paths and retains a filtered selection", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    await publishFiles(fixture, [htmlFile("index.html", "Earlier")], {name: "Earlier guide"});
    const release = await publishFiles(fixture, [
      htmlFile("index.html", "Home"), htmlFile("birds/index.html", "Bird key"),
      ...Array.from({length: 498}, (_, i) => htmlFile(`areas/${i}/map.html`, `Zone ${i}`)),
    ]);
    const url = new URL(release.links.review);
    url.searchParams.delete("view");
    await page.goto(url.href);
    await page.getByRole("tab", {name: "Files"}).click();
    const search = page.getByRole("searchbox", {name: "Search file paths"});
    const results = page.getByRole("list", {name: "Version files"});
    const selected = page.getByRole("region", {name: "Selected file"});
    await expect(results.getByRole("button")).toHaveCount(500);
    await search.fill("INDEX.HTML");
    const matches = results.getByRole("button");
    await expect(matches).toHaveCount(2);
    await search.press("ArrowDown");
    await expect(matches.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(matches.last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(matches.last()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(matches.first()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(search).toBeFocused();
    expect(new URL(page.url()).searchParams.get("artifact")).toBe(release.artifact.id);
    await search.fill("birds/");
    await search.press("ArrowDown");
    await expect(results.getByRole("button", {name: /birds\/index.html/u})).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(selected).toContainText("birds/index.html");
    const document = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(document.getByRole("heading", {name: "Bird key"})).toBeVisible();
    await search.fill("areas/497/");
    await expect(results.getByRole("button")).toHaveCount(1);
    await expect(selected).toContainText("birds/index.html");
    await search.fill("absent");
    await expect(page.getByText("No paths match this search.")).toBeVisible();
    await page.getByRole("button", {name: "Clear search"}).click();
    await expect(search).toBeFocused();
    await expect(results.getByRole("button")).toHaveCount(500);
    await expect(results.getByRole("button", {name: /birds\/index.html/u})).toHaveAttribute("aria-current", "true");
    expect(new URL(page.url()).searchParams.get("path")).toBe("birds/index.html");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("PRV-004-F PRV-005-B PRV-005-F: a missing file opens Files and failed HTML and image requests retry in place", async ({browser}) => {
  const fixture = await startBrowserFixture(browser, {hasTouch: true});
  const {page} = fixture;
  try {
    const release = await publishFiles(fixture, [htmlFile("index.html", "Survey"), map]);
    await page.setViewportSize({width: 320, height: 640});
    const url = new URL(release.links.review);
    url.searchParams.set("path", "old/now-missing.png");
    await page.goto(url.href);
    const failure = page.getByRole("alert");
    await expect(failure.getByRole("heading")).toHaveText("File not found");
    await expect(failure.getByRole("link", {name: "Download file"})).toHaveCount(0);
    await failure.getByRole("button", {name: "View files"}).tap();
    const list = page.getByRole("list", {name: "Version files"});
    const failOnce = async (resource: string) => page.route(
      `**/versions/${release.version.id}/${resource}?*`,
      (route) => route.fulfill({status: 503, json: {error: {code: "TEMPORARILY_UNAVAILABLE", message: "Busy."}}}),
      {times: 1},
    );
    await failOnce("media");
    await list.getByRole("button", {name: /inlet.svg/u}).tap();
    await expect(failure.getByRole("heading")).toHaveText("Image preview unavailable");
    await expect(failure.getByRole("link", {name: "Download file"})).toBeVisible();
    await failure.getByRole("button", {name: "Retry preview"}).tap();
    await expect(page.getByRole("img", {name: /inlet.svg/u})).toBeVisible();
    await page.getByRole("button", {name: "Actual size"}).tap();
    await expect(page.getByRole("img", {name: /inlet.svg/u})).toHaveCSS("width", "1800px");
    await page.getByRole("button", {name: /View files/u}).tap();
    await failOnce("file");
    await list.getByRole("button", {name: /index.html/u}).tap();
    await expect(failure).toContainText("Busy.");
    await failure.getByRole("button", {name: "Retry preview"}).tap();
    await expect(page.frameLocator(".as-artifact-frame").frameLocator("iframe")
      .getByRole("heading", {name: "Survey"})).toBeVisible();
    await expect(page).toHaveURL(new RegExp(release.version.id, "u"));
  } finally {
    await stopBrowserFixture(fixture);
  }
});
