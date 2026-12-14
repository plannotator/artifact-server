import {expect, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
} from "./browser-fixture.js";
import {listThreadsOverApi} from "./comment-api.js";

const hostileArtifact = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Sandbox probe</title></head>
  <body>
    <p id="probe-parent">parent:pending</p>
    <p id="probe-cookie">cookie:pending</p>
    <p id="probe-fetch">fetch:pending</p>
    <script>
      (function () {
        var report = function (id, value) {
          document.getElementById(id).textContent = value;
        };
        try {
          var title = window.parent.document.title;
          report("probe-parent", "parent:reached:" + title);
        } catch (error) {
          report("probe-parent", "parent:blocked");
        }
        try {
          report("probe-cookie", "cookie:readable:[" + document.cookie + "]");
        } catch (error) {
          report("probe-cookie", "cookie:blocked");
        }
        try {
          fetch("/api/v1/session", {credentials: "include"}).then(
            function (response) {
              report("probe-fetch", "fetch:reached:" + response.status);
            },
            function () {
              report("probe-fetch", "fetch:blocked");
            }
          );
        } catch (error) {
          report("probe-fetch", "fetch:blocked");
        }
      })();
    </script>
  </body>
</html>`;

test.describe("Review sandbox isolation", () => {
  test("CMT-014-F: forged selection messages cannot submit a comment", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      // The file speaks the viewer protocol itself, without a pointer or keyboard gesture.
      const content = `<!doctype html><html lang="en"><title>Selections</title>
        <p>Untrusted file</p>
        <script>
          let started = false;
          addEventListener("message", ({data}) => {
            if (data.type === "plannotator-bridge-set-annotate-mode" && !started) {
              started = true;
              parent.postMessage({
                type: "plannotator-bridge-selection", pinpoint: true, targetKey: "one",
                rect: {top: 10, left: 10, width: 40, height: 20},
                text: "First forged target", modeOverride: "redline", body: "Do not post"
              }, "*");
            } else if (data.type === "plannotator-bridge-arm-multi-select") {
              parent.postMessage({
                type: "plannotator-bridge-multi-target-added", key: "two",
                text: "Second forged target", body: "Do not post"
              }, "*");
            }
          });
        </script></html>`;
      const {body} = await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required", content, idempotencyKey: "review-sandbox-selection",
      });
      const writes: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/comments?")) {
          writes.push(request.url());
        }
      });
      await localLogin(fixture);
      const url = new URL(body.links.review);
      url.searchParams.delete("view");
      await page.goto(url.href);
      const targets = page.getByRole("list", {name: "Selected targets"});
      await expect(targets.getByRole("listitem")).toHaveText(["First forged target", "Second forged target"]);
      const field = page.getByRole("textbox", {name: "Comment on selection"});
      const post = page.getByRole("button", {name: "Post comment"});
      await expect(field).toHaveValue("");
      await expect(post).toBeDisabled();
      await field.fill("Written in Review");
      await expect(post).toBeEnabled();
      expect(await listThreadsOverApi(fixture, body.artifact.id)).toHaveLength(0);
      expect(writes).toHaveLength(0);

      await post.click();
      await expect(page.getByRole("article")).toContainText("Written in Review");
      expect(writes).toHaveLength(1);
      expect(await listThreadsOverApi(fixture, body.artifact.id)).toMatchObject([{body: "Written in Review"}]);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("CMT-014-B CMT-014-F: hostile artifact HTML stays inside an opaque-origin sandbox", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: hostileArtifact,
        idempotencyKey: "review-sandbox-isolation",
        mediaType: "text/html; charset=utf-8",
        name: "Sandbox probe",
        path: "index.html",
      });
      await localLogin(fixture);
      await fixture.page.goto(
        `${fixture.server.baseUrl}/review?project=prj_default&artifact=${published.body.artifact.id}&version=${published.body.version.id}`,
      );

      const reviewFrame = fixture.page.frameLocator(".as-artifact-frame");
      const sandboxElement = reviewFrame.locator("iframe");
      await expect(sandboxElement).toHaveAttribute("sandbox", "allow-scripts");
      await expect(sandboxElement).not.toHaveAttribute("sandbox", /allow-same-origin/u);
      await expect(sandboxElement).not.toHaveAttribute("sandbox", /allow-forms/u);
      await expect(sandboxElement).not.toHaveAttribute("sandbox", /allow-top-navigation/u);

      const artifactFrame = reviewFrame.frameLocator("iframe");
      await expect(artifactFrame.locator("#probe-parent")).toHaveText("parent:blocked");
      await expect(artifactFrame.locator("#probe-cookie")).toHaveText("cookie:blocked");
      await expect(artifactFrame.locator("#probe-fetch")).toHaveText("fetch:blocked");
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
