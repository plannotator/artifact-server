import {expect, test, type Page} from "@playwright/test";

import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";
import {publishFiles} from "./review-files-fixture.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>';

function textFile(path: string, text: string, mediaType = "text/html; charset=utf-8") {
  return {bytes: new TextEncoder().encode(text), mediaType, path};
}

/** The pages a reviewer's browser refused to frame. */
function refusedFrames(page: Page): string[] {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (/violates the following Content Security Policy directive/u.test(message.text())) {
      refused.push(message.text());
    }
  });
  return refused;
}

test.describe("Review nested frames", () => {
  test("CMT-023-B: an artifact's own embedded pages render in Review", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const refused = refusedFrames(page);
      const published = await publishFiles(fixture, [
        textFile("index.html", `<!doctype html><html lang="en"><title>Mockups</title>
          <h1>Mockups</h1>
          <iframe id="eager" title="Eager" src="pages/one.html"></iframe>
          <iframe id="lazy" title="Lazy" loading="lazy" src="pages/one.html"></iframe>
          <script>
            const frame = document.createElement("iframe");
            frame.id = "scripted";
            frame.title = "Scripted";
            frame.src = "pages/one.html";
            document.body.append(frame);
          </script></html>`),
        textFile("pages/one.html", `<!doctype html><html lang="en"><title>One</title>
          <h2>Mockup one</h2><img alt="Preview" src="../images/one.svg">
          <iframe id="inner" title="Inner" src="two.html"></iframe></html>`),
        textFile("pages/two.html", "<!doctype html><title>Two</title><h3>Mockup two</h3>"),
        textFile("images/one.svg", svg, "image/svg+xml"),
      ]);
      await localLogin(fixture);
      await page.goto(
        `${fixture.server.baseUrl}/review?project=prj_default&artifact=${published.artifact.id}&version=${published.version.id}`,
      );
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
      await expect(preview.locator("h1")).toHaveText("Mockups");
      await Promise.all(["eager", "lazy", "scripted"].map(async (id) => {
        const nested = preview.frameLocator(`#${id}`);
        await expect(nested.locator("h2")).toHaveText("Mockup one");
        await expect.poll(() => nested.getByRole("img", {name: "Preview"})
          .evaluate((image) => image instanceof HTMLImageElement ? image.naturalWidth : 0)).toBe(40);
        await expect(nested.frameLocator("#inner").locator("h3")).toHaveText("Mockup two");
      }));
      expect(refused).toEqual([]);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("CMT-023-F: embedded pages stay sandboxed, and other origins stay blocked", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const refused = refusedFrames(page);
      const appUrl = fixture.server.baseUrl;
      const published = await publishFiles(fixture, [
        textFile("index.html", `<!doctype html><html lang="en"><title>Host page</title>
          <h1>Host page</h1>
          <iframe id="own" title="Own" src="probe.html"></iframe>
          <iframe id="app" title="App" src="${appUrl}/review?project=prj_default"></iframe>
          <iframe id="other" title="Other" src="https://blocked.example/"></iframe></html>`),
        textFile("probe.html", `<!doctype html><html lang="en"><title>Probe</title>
          <ul><li id="origin"></li><li id="cookie"></li><li id="storage"></li><li id="top"></li>
          <li id="navigate"></li><li id="fetch"></li></ul>
          <script>
            const attempt = (id, run) => {
              try { document.getElementById(id).textContent = id + ":" + run(); }
              catch { document.getElementById(id).textContent = id + ":blocked"; }
            };
            attempt("origin", () => self.origin);
            attempt("cookie", () => document.cookie);
            attempt("storage", () => localStorage.length);
            attempt("top", () => top.document.title);
            attempt("navigate", () => { top.location.href = "https://blocked.example/"; return "allowed"; });
            fetch("${appUrl}/api/v1/session", {credentials: "include"})
              .then((response) => response.text())
              .then(() => { document.getElementById("fetch").textContent = "fetch:read"; })
              .catch(() => { document.getElementById("fetch").textContent = "fetch:blocked"; });
          </script></html>`),
      ]);
      await localLogin(fixture);
      const reviewUrl =
        `${appUrl}/review?project=prj_default&artifact=${published.artifact.id}&version=${published.version.id}`;
      await page.goto(reviewUrl);
      const preview = page.frameLocator(".as-artifact-frame").frameLocator("iframe");
      const probe = preview.frameLocator("#own");
      await expect(probe.locator("li")).toHaveText([
        "origin:null", "cookie:blocked", "storage:blocked", "top:blocked", "navigate:blocked", "fetch:blocked",
      ]);
      await expect.poll(() => refused.filter((text) => text.includes("frame-src")).length).toBe(2);
      expect(refused.some((text) => text.includes(appUrl))).toBe(true);
      expect(refused.some((text) => text.includes("https://blocked.example/"))).toBe(true);
      expect(page.frames().map((frame) => frame.url()).filter((url) => url.startsWith(appUrl)))
        .toEqual([reviewUrl, `${appUrl}/review-frame`]);
      expect(page.url()).toBe(reviewUrl);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
