import {readFile} from "node:fs/promises";
import {expect, test} from "@playwright/test";

import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {htmlFile, publishFiles} from "./review-files-fixture.js";

const pdf = {
  bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF"),
  mediaType: "application/pdf",
  path: "report.pdf",
};
const word = {
  bytes: new Uint8Array([80, 75, 3, 4, 0, 255]),
  mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  path: "report.docx",
};

function documentFile(body: string, path = "index.html") {
  return {
    bytes: new TextEncoder().encode(`<!doctype html><title>Reports</title>${body}`),
    mediaType: "text/html; charset=utf-8",
    path,
  };
}

test("CMT-024-B: Interact downloads inline PDF and attached Word files from the displayed version", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const index = documentFile(`
      <a href="report.pdf" download>Download PDF</a>
      <a href="report.docx" download>Download Word</a>`);
    const release = await publishFiles(fixture, [index, pdf, word], {mode: "interact"});
    await publishFiles(fixture, [htmlFile("index.html", "Replacement")], {previous: release});
    await localLogin(fixture);
    await page.goto(release.links.review);
    const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
    await expect(preview.getByText("Download PDF")).toBeVisible();
    const reviewUrl = page.url();
    const checkDownload = async (name: string, file: typeof pdf): Promise<void> => {
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        preview.getByRole("link", {name}).click(),
      ]);
      const url = new URL(download.url());
      expect(url.origin).toBe(new URL(reviewUrl).origin);
      expect(url.pathname).toBe(`/api/v1/artifacts/${release.artifact.id}/versions/${release.version.id}/file`);
      expect(url.searchParams.get("path")).toBe(file.path);
      expect(download.suggestedFilename()).toBe(file.path);
      expect(new Uint8Array(await readFile(await download.path()))).toEqual(file.bytes);
      expect(await preview.locator("body").evaluate(() => location.href)).toBe("about:srcdoc");
      expect(page.url()).toBe(reviewUrl);
    };
    await checkDownload("Download PDF", pdf);
    await checkDownload("Download Word", word);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("CMT-024-F: only uncanceled user clicks on bundled downloads in Interact can request a file", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const {page} = fixture;
  try {
    const index = documentFile(`
      <a id="valid" href="./report%20copy.pdf" download="other.exe"><span>Report</span></a>
      <a href="/report.docx" download onclick="event.preventDefault()">Canceled</a>
      <a href="missing.pdf" download>Missing</a>
      <a href="https://example.invalid/report.docx" download>External</a>
      <a href="//example.invalid/report.docx" download>Network</a>
      <a href="data:text/plain,other" download>Data</a>
      <a href="javascript:document.title='ran'" download>Script</a>
      <a href="../%2e%2e/report.docx" download>Traversal</a>
      <a href="/bad%zz" download>Malformed</a>
      <button id="forge">Forge</button>
      <script>
        const channel = new MessageChannel();
        parent.postMessage("as-review-downloads", "*", [channel.port2]);
        document.getElementById("forge").onclick = () => {
          document.getElementById("valid").click();
          document.getElementById("forge").closest = () => document.getElementById("valid");
          channel.port1.postMessage("/report.docx");
          const message = {type: "as-review-download", v: 1, href: "/report.docx"};
          parent.postMessage(message, "*");
          top.postMessage(message, "*");
        };
      </script>`, "docs/index.html");
    const release = await publishFiles(fixture, [
      index, {...pdf, path: "docs/report copy.pdf"}, word,
    ], {entry: index.path, mode: "interact"});
    await localLogin(fixture);
    await page.goto(release.links.review);
    const review = page.frameLocator(".as-artifact-frame");
    const preview = review.frameLocator("iframe");
    await expect(review.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    await expect(preview.locator("#valid")).toBeVisible();
    const downloads: string[] = [];
    const requests: string[] = [];
    page.on("download", (download) => downloads.push(download.suggestedFilename()));
    page.on("request", (request) => {
      if (request.isNavigationRequest()) requests.push(request.url());
    });
    await preview.getByText("Forge", {exact: true}).click();
    await preview.getByText("Canceled", {exact: true}).click();
    await preview.getByText("Missing", {exact: true}).click();
    await preview.getByText("External", {exact: true}).click();
    await preview.getByText("Network", {exact: true}).click();
    await preview.getByText("Data", {exact: true}).click();
    await preview.getByText("Script", {exact: true}).click();
    await preview.getByText("Traversal", {exact: true}).click();
    await preview.getByText("Malformed", {exact: true}).click();
    await preview.locator("#valid").click({modifiers: ["Control"]});
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      preview.locator("#valid span").click(),
    ]);
    expect(download.suggestedFilename()).toBe("report copy.pdf");
    expect(new Uint8Array(await readFile(await download.path()))).toEqual(pdf.bytes);
    await page.getByRole("button", {name: "Annotate mode"}).click();
    await preview.locator("#valid span").click();
    await expect(page.getByRole("textbox", {name: "Comment on selection"})).toBeVisible();
    expect(downloads).toEqual(["report copy.pdf"]);
    expect(requests).toEqual([]);
    expect(await preview.locator("body").evaluate(() => [origin, location.href, document.title]))
      .toEqual(["null", "about:srcdoc", "Reports"]);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
