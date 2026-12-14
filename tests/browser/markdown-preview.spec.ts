import {expect, test, type FrameLocator, type Request} from "@playwright/test";

import {
  commitStagedUpload,
  createStagedUpload,
  publishNew,
  publishVersion,
  uploadEveryStagedFile,
  type PublishResponse,
} from "../support/publishing.js";
import {listThreadsOverApi} from "./comment-api.js";
import {localLogin, startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";

function reviewUrl(fixture: BrowserFixture, publication: PublishResponse): string {
  return `${fixture.server.baseUrl}/review?project=prj_default&artifact=${publication.artifact.id}&version=${publication.version.id}`;
}

function markdownDocument(fixture: BrowserFixture): FrameLocator {
  return fixture.page.frameLocator(".as-artifact-frame").frameLocator("iframe");
}

const richSource = `# Native document\n\nOriginal **formatted** text.\n\n[Jump to title](#native-document)\n\n| Name | Value |\n| --- | --- |\n| Markdown | Native |\n\n- [x] Complete\n- [ ] Pending\n\n~~~typescript\nconst answer: number = 42;\n~~~\n\n~~~mermaid\ngraph TD\n  Start --> Finish\n~~~\n\n## Foo\n\n## Foo\n\n## Foo-1\n`;

/** Web assets that only a Markdown preview, its highlighter, or its diagrams may load. */
const markdownOnlyAsset = /\/assets\/(?:markdown-renderer-|markdown-diagram\/|diagram-sandbox-client-|engine-javascript-|github-(?:light|dark)-)/u;

function largeDocument(targetBytes: number): string {
  const parts = ["# Large document\n"];
  let size = parts[0]?.length ?? 0;
  for (let index = 0; size < targetBytes; index += 1) {
    const code = index % 25 === 0
      ? `~~~typescript\nexport const value${index}: number = ${index};\n~~~\n\n`
      : "";
    const section = `\n## Section ${index}\n\nParagraph ${index} has **bold**, _emphasis_, \`code\`, and a [link](https://example.test/${index}). `
      + "The quick brown fox jumps over the lazy dog while reviewers leave careful comments on the rendered text.\n\n"
      + `- item ${index}\n- [x] done ${index}\n\n| a | b |\n| - | - |\n| ${index} | two |\n\n${code}`;
    parts.push(section);
    size += section.length;
  }
  return parts.join("");
}

test.describe("Native Markdown review", () => {
  test("MDV-001-B: GFM preview, literal source, download and immutable history", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const first = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: richSource,
        idempotencyKey: "markdown-preview-rich", mediaType: "text/markdown; charset=utf-8",
        name: "Native Markdown", path: "docs/readme.md",
      })).body;
      const second = (await publishVersion(fixture.server, fixture.installation, {
        artifactId: first.artifact.id, content: "# Second immutable version\n",
        expectedCurrentVersionId: first.version.id, idempotencyKey: "markdown-new-version",
        mediaType: "text/markdown", path: "docs/readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, first));
      const document = markdownDocument(fixture);
      await expect(document.getByRole("heading", {name: "Native document"})).toBeVisible();
      await expect(document.getByRole("table")).toContainText("Markdown");
      await expect(document.getByRole("checkbox")).toHaveCount(2);
      await expect(document.getByRole("checkbox").first()).toBeChecked();
      const headingIds = await document.locator("h2").evaluateAll((nodes) => nodes.map((node) => node.id));
      expect(new Set(headingIds).size).toBe(3);
      await fixture.page.getByRole("tab", {name: "Preview", exact: true}).focus();
      await fixture.page.keyboard.press("ArrowRight");
      await expect(fixture.page.getByRole("tab", {name: "Source", exact: true})).toBeFocused();
      await expect(fixture.page.getByRole("tab", {name: "Source", exact: true})).toHaveAttribute("aria-selected", "true");
      expect(await fixture.page.locator(".as-markdown-source code").textContent()).toBe(richSource);
      const download = fixture.page.getByRole("link", {name: "Download", exact: true});
      const href = await download.getAttribute("href");
      expect(href).toContain(first.version.id);
      if (href === null) throw new Error("Markdown download is unavailable.");
      const response = await fixture.context.request.get(new URL(href, fixture.server.baseUrl).toString());
      expect(response.ok()).toBe(true);
      expect(await response.text()).toBe(richSource);
      await fixture.page.getByRole("button", {name: "Use light theme"}).click();
      await expect(fixture.page.getByRole("tab", {name: "Source", exact: true})).toHaveAttribute("aria-selected", "true");
      await fixture.page.getByRole("tab", {name: "Preview", exact: true}).click();
      await expect(document.getByRole("heading", {name: "Native document"})).toBeVisible();
      await expect.poll(() => document.locator("html").evaluate((node) => getComputedStyle(node).colorScheme)).toBe("light");
      await fixture.page.getByRole("button", {name: /^Annotate mode:/u}).click();
      await document.getByRole("link", {name: "Jump to title"}).click();
      await expect(document.getByRole("heading", {name: "Native document"})).toBeVisible();
      await expect.poll(() => document.locator("html").evaluate(() => window.location.hash)).toBe("#native-document");
      await fixture.page.goto(reviewUrl(fixture, second));
      await expect(document.getByRole("heading", {name: "Second immutable version"})).toBeVisible();
      await fixture.page.goto(reviewUrl(fixture, first));
      await expect(document.getByRole("heading", {name: "Native document"})).toBeVisible();
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-001-F: declared MIME routing, oversized Markdown, and a failed lease keep the file readable", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const unknown = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "# Must not be rendered",
        idempotencyKey: "markdown-unknown", mediaType: "application/octet-stream", path: "readme.md",
      })).body;
      const large = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "x".repeat(1_048_577),
        idempotencyKey: "markdown-preview-large", mediaType: "text/markdown", path: "large.md",
      })).body;
      const source = "# Recoverable source\n\nOriginal bytes remain readable.\n";
      const recoverable = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: source, idempotencyKey: "markdown-preview-lease-recovery",
        mediaType: "text/markdown", path: "readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, unknown));
      await expect(fixture.page.getByRole("heading", {name: "Preview not supported"})).toBeVisible();
      await expect(fixture.page.getByRole("tab", {name: "Source", exact: true})).toHaveCount(0);
      await fixture.page.goto(reviewUrl(fixture, large));
      await expect(fixture.page.getByRole("alert")).toContainText("up to 1 MiB");
      await expect(fixture.page.getByRole("alert").getByRole("link", {name: "Download file"})).toBeVisible();
      await expect(fixture.page.getByRole("alert").getByRole("button", {name: "Retry preview"})).toHaveCount(0);

      // Every lease is refused until the test allows one, so the outcome does
      // not depend on which page issued the first request.
      let leasesAllowed = false;
      let refused = 0;
      let granted = 0;
      await fixture.page.route(/\/preview-leases\?/u, async (route) => {
        if (leasesAllowed) {
          granted += 1;
          await route.continue();
          return;
        }
        refused += 1;
        await route.fulfill({json: {error: {code: "UNAVAILABLE", message: "Preview lease temporarily unavailable"}}, status: 503});
      });
      await fixture.page.goto(reviewUrl(fixture, recoverable));
      await expect(fixture.page.getByRole("heading", {name: "Preview unavailable"})).toBeVisible();
      expect(refused).toBeGreaterThan(0);
      await fixture.page.getByRole("tab", {name: "Source", exact: true}).click();
      await expect(fixture.page.locator(".as-markdown-source")).toBeVisible();
      expect(await fixture.page.locator(".as-markdown-source code").textContent()).toBe(source);
      await fixture.page.getByRole("tab", {name: "Preview", exact: true}).click();
      leasesAllowed = true;
      await fixture.page.getByRole("button", {name: "Retry preview"}).click();
      await expect(markdownDocument(fixture).getByRole("heading", {name: "Recoverable source"})).toBeVisible();
      expect(granted).toBe(1);
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-002-B: highlighted code, Mermaid in both themes, and readable fallbacks", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const publication = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: `${richSource}\n~~~mermaid\nnot a diagram !!!\n~~~\n\n~~~unrecognized-language\n<literal> & code\n~~~`,
        idempotencyKey: "markdown-diagrams", mediaType: "text/markdown", path: "readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, publication));
      const document = markdownDocument(fixture);
      const visibleDiagrams = document.locator(".markdown-diagram svg").filter({visible: true});
      await expect(document.locator("pre.shiki span[style]").first()).toBeVisible();
      await expect(visibleDiagrams).toHaveCount(1);
      await expect(visibleDiagrams).toContainText("Start");
      await expect(document.locator(".markdown-diagram svg")).toHaveCount(2);
      await expect(document.locator("pre").filter({hasText: "not a diagram !!!"})).toBeVisible();
      await expect(document.locator("pre").filter({hasText: "<literal> & code"})).toBeVisible();
      const darkKeyword = await document.locator("pre.shiki span[style]").first().evaluate((node) => getComputedStyle(node).color);
      const darkDiagram = await visibleDiagrams.first().getAttribute("id");
      await fixture.page.getByRole("button", {name: "Use light theme"}).click();
      await expect.poll(() => document.locator("pre.shiki span[style]").first().evaluate((node) => getComputedStyle(node).color)).not.toBe(darkKeyword);
      await expect(visibleDiagrams).toHaveCount(1);
      expect(await visibleDiagrams.first().getAttribute("id")).not.toBe(darkDiagram);
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-002-F: raw HTML, unsafe links, Mermaid overrides and diagram image traffic stay inert", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const probeUrl = `${fixture.server.baseUrl}/diagram-resource-probe`;
      const requested: Request[] = [];
      const failed: Request[] = [];
      let reachedNetwork = 0;
      await fixture.context.route(`${probeUrl}*`, async (route) => {
        reachedNetwork += 1;
        await route.abort();
      });
      fixture.context.on("request", (request) => {
        if (request.url().startsWith(probeUrl)) requested.push(request);
      });
      fixture.context.on("requestfailed", (request) => {
        if (request.url().startsWith(probeUrl)) failed.push(request);
      });
      const hostile = `# Safe document\n\n<script>parent.document.body.dataset.mdCompromised='yes'</script>\n\n<img src=x onerror="parent.document.body.dataset.mdCompromised='yes'">\n\n[Unsafe](javascript:alert(1))\n\n![External](https://attacker.invalid/pixel.png)\n\n![Traversal](%2e%2e/%2e%2e/private.png)\n\n~~~mermaid\n%%{init: {"securityLevel": "loose", "flowchart": {"htmlLabels": true}}}%%\ngraph TD\n A[Safe] --> B[Document]\n click A "javascript:alert(1)"\n~~~\n\n~~~mermaid\ngraph TD\n A@{ img: "${probeUrl}", label: "Hostile image" }\n~~~\n\n~~~mermaid\ngraph TD\n Safe --> Finished\n~~~\n`;
      const publication = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: hostile, idempotencyKey: "markdown-hostile",
        mediaType: "text/markdown", path: "docs/readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, publication));
      const review = fixture.page.frameLocator(".as-artifact-frame");
      const document = review.frameLocator("iframe");
      await expect(document.getByRole("heading", {name: "Safe document"})).toBeVisible({timeout: 20_000});
      await expect(review.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
      await expect(document.locator("iframe, object, embed, foreignObject, [onerror], [onclick]")).toHaveCount(0);
      await expect(document.locator('a[href^="javascript:"], img[src*="attacker.invalid"], img[src*="private.png"]')).toHaveCount(0);
      expect((await document.locator("script").allTextContents()).join("\n")).not.toContain("mdCompromised");
      await expect(document.getByText("<script>parent.document.body.dataset.mdCompromised='yes'</script>")).toBeVisible();
      await expect(document.locator("pre").filter({hasText: "securityLevel"})).toBeVisible();
      await expect(document.locator("pre").filter({hasText: "Hostile image"})).toBeVisible();
      const visibleDiagrams = document.locator(".markdown-diagram svg").filter({visible: true});
      await expect(visibleDiagrams).toHaveCount(1);
      await expect(visibleDiagrams).toContainText("Finished");
      await expect(fixture.page.locator("body")).not.toHaveAttribute("data-md-compromised", "yes");
      // Chromium reports CSP-blocked attempts as request events, although no
      // HTTP request reaches the routing boundary or receives a response.
      expect(reachedNetwork).toBe(0);
      await expect.poll(() => failed.length).toBe(requested.length);
      for (const request of failed) expect(request.failure()?.errorText).toMatch(/csp|content.security.policy/iu);
      expect(await Promise.all(requested.map((request) => request.response()))).toEqual(requested.map(() => null));
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-003-B: bundled images, file and web links, and anchored comments stay version scoped", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const files = [
        {bytes: new TextEncoder().encode("# Bundled document\n\nReview this paragraph.\n\n![Bundled image](../assets/pixel.svg)\n\n![Spaced image](<../assets/space name.svg>)\n\n[Bundled file](../assets/pixel.svg)\n\n[Next chapter](next.md)\n\n[Project site](https://example.test/project)\n"), mediaType: "text/markdown", path: "docs/readme.md"},
        {bytes: new TextEncoder().encode("# Next chapter\n\nSecond file.\n"), mediaType: "text/markdown", path: "docs/next.md"},
        {bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="red"/></svg>'), mediaType: "image/svg+xml", path: "assets/pixel.svg"},
        {bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="blue"/></svg>'), mediaType: "image/svg+xml", path: "assets/space name.svg"},
      ];
      const staged = await createStagedUpload(fixture.server, fixture.installation, "docs/readme.md", files);
      for (const response of await uploadEveryStagedFile(fixture.installation, staged.body, files)) expect(response.ok).toBe(true);
      const publication = (await commitStagedUpload(fixture.installation, staged.body, "markdown-preview-bundle", {
        accessSetting: "account_required", kind: "new_artifact", name: "Markdown bundle",
      })).body;
      const next = (await publishVersion(fixture.server, fixture.installation, {
        artifactId: publication.artifact.id, content: "# New document\n\nNo previous feedback.\n",
        expectedCurrentVersionId: publication.version.id, idempotencyKey: "markdown-bundle-new",
        mediaType: "text/markdown", path: "docs/readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, publication));
      const document = markdownDocument(fixture);
      const image = document.getByRole("img", {name: "Bundled image"});
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(12);
      const spacedImage = document.getByRole("img", {name: "Spaced image"});
      await expect.poll(() => spacedImage.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(12);
      await expect(spacedImage).toHaveAttribute("src", /space%20name\.svg/u);
      const src = await image.getAttribute("src");
      expect(src).toContain("/assets/pixel.svg");
      expect(await document.getByRole("link", {name: "Bundled file"}).getAttribute("href")).toBe(src);

      await fixture.context.route("https://example.test/**", async (route) => {
        await route.fulfill({body: "<!doctype html><title>Project site</title>", contentType: "text/html"});
      });
      const reviewFrame = fixture.page.frameLocator(".as-artifact-frame");
      await document.getByText("Review this paragraph.", {exact: true}).click();
      const composer = reviewFrame.getByPlaceholder("Add a comment...");
      await expect(composer).toBeVisible();
      await composer.fill("Markdown anchored feedback");
      await fixture.page.getByRole("button", {name: "Use light theme"}).click();
      await expect.poll(() => document.locator("html").evaluate((node) => getComputedStyle(node).colorScheme)).toBe("light");
      await expect(composer).toHaveValue("Markdown anchored feedback");
      await reviewFrame.getByRole("button", {name: "Save", exact: true}).click();
      await expect(fixture.page.getByText("Markdown anchored feedback", {exact: true})).toBeVisible();
      await expect(async () => {
        const stored = await listThreadsOverApi(fixture, publication.artifact.id);
        expect(stored).toHaveLength(1);
        expect(stored[0]?.path).toBe("docs/readme.md");
        expect(stored[0]?.versionId).toBe(publication.version.id);
        expect(stored[0]?.anchor).not.toBeNull();
      }).toPass();
      await fixture.page.reload();
      await expect(document.locator("button[data-plannotator-marker]")).toHaveCount(1);

      // In Interact mode, a web link opens a new tab from Review and a link to
      // another file in this version selects that file.
      await fixture.page.getByRole("button", {name: /^Annotate mode:/u}).click();
      const popup = fixture.page.waitForEvent("popup");
      await document.getByRole("link", {name: "Project site"}).click();
      const opened = await popup;
      await expect(opened).toHaveURL("https://example.test/project");
      expect(await opened.evaluate(() => window.opener)).toBeNull();
      await opened.close();
      await document.getByRole("link", {name: "Next chapter"}).click();
      await expect(document.getByRole("heading", {name: "Next chapter"})).toBeVisible();
      await expect(fixture.page).toHaveURL(/path=docs%2Fnext\.md/u);

      await fixture.page.goto(reviewUrl(fixture, next));
      await expect(document.getByRole("heading", {name: "New document"})).toBeVisible();
      await fixture.page.getByRole("tab", {name: /^Comments/u}).click();
      await expect(fixture.page.getByText("Markdown anchored feedback", {exact: true})).toHaveCount(0);
      await expect(document.locator("button[data-plannotator-marker]")).toHaveCount(0);

      await fixture.page.goto(`${reviewUrl(fixture, publication)}&view=focus`);
      await expect(document.getByRole("heading", {name: "Bundled document"})).toBeVisible();
      await fixture.page.setViewportSize({width: 375, height: 720});
      const sourceTab = fixture.page.getByRole("tab", {name: "Source", exact: true});
      await expect(sourceTab).toBeVisible();
      const bounds = await sourceTab.boundingBox();
      expect(bounds).not.toBeNull();
      expect((bounds?.x ?? -1) + (bounds?.width ?? 0)).toBeLessThanOrEqual(375);
      await sourceTab.click();
      await expect(fixture.page.getByRole("button", {name: /Annotate mode|Interact mode/u})).toBeDisabled();
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-003-F: delayed real source cannot replace a newly selected immutable version", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    let releaseSource: (() => void) | undefined;
    try {
      const first = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "# Delayed document\n", idempotencyKey: "markdown-preview-delayed",
        mediaType: "text/markdown", path: "readme.md",
      })).body;
      const second = (await publishVersion(fixture.server, fixture.installation, {
        artifactId: first.artifact.id, expectedCurrentVersionId: first.version.id,
        content: "# Selected document\n\n![Missing image](absent.png)\n\n[Missing file](absent.txt)\n",
        idempotencyKey: "markdown-preview-selected", mediaType: "text/markdown", path: "readme.md",
      })).body;
      await localLogin(fixture);
      let notifyHeld: (() => void) | undefined;
      const held = new Promise<void>((resolve) => { notifyHeld = resolve; });
      const released = new Promise<void>((resolve) => { releaseSource = resolve; });
      await fixture.page.route(new RegExp(`/versions/${first.version.id}/file\\?`, "u"), async (route) => {
        const response = await route.fetch();
        notifyHeld?.();
        await released;
        await route.fulfill({response});
      });
      await fixture.page.goto(reviewUrl(fixture, first));
      await held;
      await fixture.page.getByRole("tab", {name: /^Versions/u}).click();
      await fixture.page.getByRole("button", {name: /^Version 2/u}).click();
      const document = markdownDocument(fixture);
      await expect(document.getByRole("heading", {name: "Selected document"})).toBeVisible();
      const delivered = fixture.page.waitForResponse((response) => response.url().includes(`/versions/${first.version.id}/file?`));
      releaseSource?.();
      await (await delivered).finished();
      await fixture.page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));
      await expect(document.getByRole("heading", {name: "Selected document"})).toBeVisible();
      await expect(document.getByRole("heading", {name: "Delayed document"})).toHaveCount(0);
      await expect(document.locator('img[src*="absent"], a[href*="absent"]')).toHaveCount(0);
      await expect(document.getByText("Missing image", {exact: true})).toBeVisible();
      await expect(document.getByText("Missing file", {exact: true})).toBeVisible();
      expect(fixture.page.url()).toContain(second.version.id);
    } finally {
      releaseSource?.();
      await stopBrowserFixture(fixture);
    }
  });

  test("document code budget falls back to literal code without losing Source", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const source = Array.from({length: 129}, (_, index) => `~~~typescript\nconst value${index} = ${index};\n~~~`).join("\n\n");
      const publication = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: source, idempotencyKey: "markdown-preview-code-budget",
        mediaType: "text/markdown", path: "readme.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, publication));
      const document = markdownDocument(fixture);
      await expect(document.locator("pre > code")).toHaveCount(129);
      await expect(document.locator("pre.shiki")).toHaveCount(128);
      await expect(document.locator("pre").last()).toHaveText("const value128 = 128;");
      await fixture.page.getByRole("tab", {name: "Source", exact: true}).click();
      expect(await fixture.page.locator(".as-markdown-source code").textContent()).toBe(source);
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-004-B: Markdown, highlighter and diagram code load only for documents that use them", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const prose = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "# Prose only\n\nNo code and no diagrams.\n",
        idempotencyKey: "markdown-budget-prose", mediaType: "text/markdown", name: "Prose", path: "prose.md",
      })).body;
      const diagram = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "# Diagram\n\n~~~mermaid\ngraph LR\n  Draft --> Review\n~~~\n",
        idempotencyKey: "markdown-budget-diagram", mediaType: "text/markdown", name: "Diagram", path: "diagram.md",
      })).body;
      // Published last, so the signed-in landing page opens this HTML artifact.
      const html = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: "<!doctype html><h1>Plain page</h1>",
        idempotencyKey: "markdown-budget-html", mediaType: "text/html", name: "Plain page", path: "index.html",
      })).body;
      await localLogin(fixture);
      const assets: string[] = [];
      fixture.page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/assets/")) assets.push(url.pathname);
      });

      await fixture.page.goto(reviewUrl(fixture, html));
      await expect(markdownDocument(fixture).getByRole("heading", {name: "Plain page"})).toBeVisible();
      expect(assets.filter((asset) => markdownOnlyAsset.test(asset))).toEqual([]);

      assets.length = 0;
      await fixture.page.goto(reviewUrl(fixture, prose));
      await expect(markdownDocument(fixture).getByRole("heading", {name: "Prose only"})).toBeVisible();
      expect(assets.some((asset) => asset.includes("/assets/markdown-renderer-"))).toBe(true);
      expect(assets.filter((asset) => /markdown-diagram\/|engine-javascript-|github-(?:light|dark)-/u.test(asset))).toEqual([]);

      assets.length = 0;
      await fixture.page.goto(reviewUrl(fixture, diagram));
      await expect(markdownDocument(fixture).locator(".markdown-diagram svg").filter({visible: true})).toContainText("Review");
      const renderer = assets.filter((asset) => asset.startsWith("/assets/markdown-diagram/"));
      expect(renderer.length).toBeGreaterThan(0);
      // Mermaid fetches only the diagram types the document uses.
      expect(renderer.some((asset) => /sequence|gantt|architecture|mindmap/iu.test(asset))).toBe(false);
    } finally { await stopBrowserFixture(fixture); }
  });

  test("MDV-004-F: a 1 MiB document renders once and switches view and theme without re-rendering", async ({browser}) => {
    test.setTimeout(120_000);
    const fixture = await startBrowserFixture(browser);
    try {
      const source = largeDocument(1_000_000);
      const publication = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content: source, idempotencyKey: "markdown-preview-one-mebibyte",
        mediaType: "text/markdown", name: "Large document", path: "large.md",
      })).body;
      await localLogin(fixture);
      await fixture.page.goto(reviewUrl(fixture, publication));
      const document = markdownDocument(fixture);
      // A generous gross-failure bound; controlled baselines live in the report.
      await expect(document.getByRole("heading", {name: "Large document"})).toBeVisible({timeout: 30_000});
      await expect(document.locator("pre.shiki")).not.toHaveCount(0);
      await document.locator("html").evaluate((node) => { node.dataset["renderProbe"] = "kept"; });

      await fixture.page.getByRole("tab", {name: "Source", exact: true}).click();
      await expect(fixture.page.locator(".as-markdown-source")).toBeVisible();
      expect(await fixture.page.locator(".as-markdown-source code").textContent()).toBe(source);
      await fixture.page.getByRole("tab", {name: "Preview", exact: true}).click();
      await expect(document.getByRole("heading", {name: "Large document"})).toBeVisible();
      await fixture.page.getByRole("button", {name: "Use light theme"}).click();
      await expect.poll(() => document.locator("html").evaluate((node) => getComputedStyle(node).colorScheme)).toBe("light");
      await expect(document.locator("html")).toHaveAttribute("data-render-probe", "kept");
    } finally { await stopBrowserFixture(fixture); }
  });
});
