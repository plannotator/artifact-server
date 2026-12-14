import {expect, test, type Browser} from "@playwright/test";

import {
  ApiClient,
  dispatchEnvelopeSchema,
  dispatchPageSchema,
  issueApiKey,
  MutableClock,
  signInAdministrator,
} from "../support/agent-dispatch.js";
import {publishNew} from "../support/publishing.js";
import {
  createTestInstallation,
  removeTestInstallation,
  startTestServer,
} from "../support/runtime-harness.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
  type BrowserFixture,
} from "./browser-fixture.js";
import {createThreadOverApi} from "./comment-api.js";

const fixtureHtml = "<!doctype html><html lang=\"en\"><head><title>Send all fixture</title></head>"
  + "<body><main><p id=\"target\">Review target</p></main></body></html>";

type SendFixture = BrowserFixture & {readonly clock: MutableClock};

async function startSendFixture(browser: Browser): Promise<SendFixture> {
  const installation = await createTestInstallation();
  const clock = new MutableClock();
  const server = await startTestServer(installation, {clock});
  const context = await browser.newContext();
  const page = await context.newPage();
  return {clock, context, installation, page, server};
}

async function stopSendFixture(fixture: SendFixture): Promise<void> {
  await fixture.context.close();
  await fixture.server.stop();
  await removeTestInstallation(fixture.installation);
}

async function connectAgent(
  fixture: BrowserFixture,
  input: {
    readonly evidence?: "channel" | "mailbox" | "native";
    readonly directory?: string;
    readonly key: string;
    readonly name: string;
  },
): Promise<{readonly agentId: string; readonly client: ApiClient}> {
  const cookies = await signInAdministrator(fixture.server, fixture.installation);
  const token = await issueApiKey(
    fixture.server,
    cookies,
    ["agent:connect"],
    `${input.name} key`,
  );
  const client = new ApiClient(fixture.server, token);
  const registration = {
    agentSessionId: `session-${input.name}`,
    connectionKey: input.key,
    displayName: input.name,
    workingDirectory: input.directory ?? `/work/${input.name}`,
  };
  const agent = await client.registerAgent(input.evidence === undefined
    ? registration
    : {
      ...registration,
      capabilities: {beacon: false, evidence: input.evidence},
    });
  return {agentId: agent.id, client};
}

test.describe("Review send-all", () => {
  test("SND-001-B SND-001-F: every comment page feeds one exact send-all action and sent-state recovery", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const published = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: fixtureHtml,
        idempotencyKey: "snd-001-page-publish",
        mediaType: "text/html; charset=utf-8",
        name: "Send all fixture",
        path: "index.html",
      })).body;
      const seeded = await Promise.all(Array.from({length: 101}, async (_, index) => {
        const thread = {
          artifactId: published.artifact.id,
          body: `Send-all comment ${String(index + 1).padStart(3, "0")}`,
          idempotencyKey: `snd-001-thread-${index}`,
          path: "index.html",
          versionId: published.version.id,
        };
        return createThreadOverApi(fixture, index === 0
          ? {
            ...thread,
            anchor: {
              htmlAnchor: {
                point: {x: 0.5, y: 0.5},
                selector: "#target",
                tagName: "P",
                text: "Review target",
              },
              originalText: "Review target",
            },
          }
          : thread);
      }));
      const agent = await connectAgent(fixture, {
        key: "snd-001-agent",
        name: "builder",
      });

      await localLogin(fixture);
      const page = fixture.page;
      await page.goto(
        `${fixture.server.baseUrl}/review?project=prj_default&artifact=${published.artifact.id}&version=${published.version.id}`,
      );
      await page.getByRole("tab", {name: "Comments"}).click();
      await expect(page.getByRole("button", {
        name: "Send all open (101) to builder",
      })).toBeVisible();
      await expect(page.getByRole("tab", {name: "Comments 101"})).toContainText("99+");
      await page.getByRole("button", {name: "Full screen", exact: true}).click();
      await page.setViewportSize({width: 320, height: 640});
      const bar = page.getByRole("toolbar", {name: "Artifact viewer controls"});
      const allComments = bar.getByRole("button", {name: "Comments 101 open"});
      await expect(allComments).toContainText("99+");
      await expect(bar.getByRole("button")).toHaveCount(5);
      await Promise.all((await bar.getByRole("button").all()).map(async (button) => {
        await expect(button).toBeInViewport({ratio: 1});
      }));
      await allComments.click();
      await expect(page.getByRole("complementary", {name: "Comments"}).getByRole("article")).toHaveCount(101);
      await page.getByRole("button", {name: "Close comments"}).click();
      await expect(allComments).toHaveAttribute("aria-expanded", "false");
      await bar.getByRole("button", {name: "Exit full screen"}).click();
      await page.setViewportSize({width: 1280, height: 720});
      const catalogRow = page.getByRole("button", {name: /Send all fixture.*101 comments across versions/u});
      await expect(catalogRow).toBeVisible();
      await expect(page.locator(".as-comment-card")).toHaveCount(101);
      const preview = page.frameLocator(".as-artifact-frame")
        .frameLocator("iframe");
      await expect(preview.locator("button[data-plannotator-marker]")).toHaveCount(1);

      await page.getByRole("button", {name: "Send all open (101) to builder"}).click();
      await expect(page.getByText("Sent 101 threads to builder")).toBeVisible();
      await expect(catalogRow).toBeVisible();
      await expect(page.locator(".as-comment-card")).toHaveCount(0);
      await expect(preview.locator("button[data-plannotator-marker]")).toHaveCount(0);

      const owner = new ApiClient(fixture.server, fixture.installation.apiToken);
      const dispatches = dispatchPageSchema.parse(
        await (await owner.listDispatches("prj_default")).json(),
      ).items;
      expect(dispatches).toHaveLength(2);
      expect(dispatches.flatMap((dispatch) => dispatch.threadIds)).toHaveLength(101);

      await page.getByRole("button", {name: "Sent (101)"}).click();
      await expect(page.locator(".as-comment-card")).toHaveCount(101);
      await expect(page.getByText("Queued", {exact: true})).toHaveCount(101);
      await expect(catalogRow).toBeVisible();

      const claimedResponse = await agent.client.claim(agent.agentId, 1);
      expect(claimedResponse.status).toBe(200);
      const claimed = dispatchEnvelopeSchema.parse(await claimedResponse.json()).dispatch;
      expect((await agent.client.reportDelivered(claimed.id, agent.agentId)).status)
        .toBe(200);
      await Promise.all(claimed.threadIds.map((threadId) =>
        owner.setThreadState(published, threadId, "resolved")
      ));
      await page.getByRole("button", {name: "Reload"}).click();
      await expect(page.getByText("Addressed", {exact: true})).toHaveCount(
        claimed.threadIds.length,
      );

      const queued = dispatches.find((dispatch) => dispatch.id !== claimed.id);
      if (queued === undefined) throw new Error("The second dispatch is missing.");
      const queuedThreadId = queued.threadIds[0];
      const queuedThread = seeded.find((thread) => thread.id === queuedThreadId);
      if (queuedThread === undefined) throw new Error("The queued thread is missing.");
      const queuedCard = page.locator(".as-comment-card").filter({
        hasText: queuedThread.body,
      });
      await queuedCard.getByRole("button", {name: "Cancel send"}).click();
      await page.getByRole("combobox", {name: "Comment filter"}).selectOption("open");
      await expect(page.locator(".as-comment-card")).toHaveCount(1);
      await expect(page.getByText(queuedThread.body)).toBeVisible();
      await expect(page.getByRole("button", {
        name: "Send all open (1) to builder",
      })).toBeVisible();
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("SND-002-B SND-002-F: destination defaults and mailbox copy follow real presence without fallback", async ({browser}) => {
    const fixture = await startSendFixture(browser);
    try {
      const published = (await publishNew(fixture.server, fixture.installation, {
        accessSetting: "account_required",
        content: fixtureHtml,
        idempotencyKey: "snd-002-page-publish",
        mediaType: "text/html; charset=utf-8",
        name: "Tier-aware send fixture",
        path: "index.html",
      })).body;
      const first = await createThreadOverApi(fixture, {
        artifactId: published.artifact.id,
        body: "First tier-aware comment",
        idempotencyKey: "snd-002-first-thread",
        path: "index.html",
        versionId: published.version.id,
      });
      await localLogin(fixture);
      const page = fixture.page;
      await page.goto(
        `${fixture.server.baseUrl}/review?project=prj_default&artifact=${published.artifact.id}&version=${published.version.id}`,
      );
      await page.getByRole("tab", {name: "Comments"}).click();
      await page.getByRole("button", {name: "Connect agent"}).click();
      await expect(page.getByRole("button", {name: "Send all open (1)…"})).toBeDisabled();
      await expect(page.getByText("No agent connected — connect one to send."))
        .toBeVisible();

      await page.keyboard.press("Escape");
      await connectAgent(fixture, {
        evidence: "native",
        key: "snd-002-live",
        name: "live",
      });
      await connectAgent(fixture, {
        evidence: "mailbox",
        key: "snd-002-mailbox",
        name: "mailbox",
      });
      await expect(page.getByRole("button", {name: "Send all open (1)…"}))
        .toBeDisabled();
      await page.getByRole("button", {
        name: "Choose agent or send with a note",
      }).first().click();
      await page.getByRole("button", {name: "mailbox /work/mailbox"}).click();
      await expect(page.getByText(
        "Queued for mailbox — it picks this up when it next checks in.",
      )).toBeVisible();

      await createThreadOverApi(fixture, {
        artifactId: published.artifact.id,
        body: "Second tier-aware comment",
        idempotencyKey: "snd-002-second-thread",
        path: "index.html",
        versionId: published.version.id,
      });
      await page.getByRole("button", {name: "Reload"}).click();
      await expect(page.getByRole("button", {
        name: "Send all open (1) to mailbox",
      })).toBeVisible();
      const rememberedDestination = () => page.evaluate(() =>
        Object.entries(window.localStorage).find(([key]) =>
          key.startsWith("dispatch-default:")
        )?.[1] ?? null
      );
      await expect.poll(rememberedDestination).toContain('"displayName":"mailbox"');

      // A stale heartbeat leaves the remembered row present but disconnected.
      // A newly registered peer stays live, so silent fall-through would be
      // observable if the control chose it.
      fixture.clock.advance(100_000);
      const replacement = await connectAgent(fixture, {
        evidence: "native",
        key: "snd-002-replacement",
        name: "replacement",
      });
      await expect(page.getByText("mailbox disconnected — pick another"))
        .toBeVisible({timeout: 20_000});
      const owner = new ApiClient(fixture.server, fixture.installation.apiToken);
      const before = dispatchPageSchema.parse(
        await (await owner.listDispatches("prj_default")).json(),
      ).items.length;
      await expect(page.getByRole("button", {
        name: "Send all open (1) to mailbox",
      })).toBeDisabled();
      expect(dispatchPageSchema.parse(
        await (await owner.listDispatches("prj_default")).json(),
      ).items).toHaveLength(before);

      await page.getByRole("button", {
        name: "Choose agent or send with a note",
      }).first().click();
      await page.getByRole("button", {name: "replacement /work/replacement"}).click();
      await expect(page.getByText("Sent 1 thread to replacement")).toBeVisible();

      // A clean disconnect deletes the registration. The dead id is not a
      // disconnected default: it is forgotten, so the same bridge name under
      // its new id becomes the ordinary one-connected-agent path.
      await createThreadOverApi(fixture, {
        artifactId: published.artifact.id,
        body: "Third tier-aware comment",
        idempotencyKey: "snd-002-third-thread",
        path: "index.html",
        versionId: published.version.id,
      });
      await page.getByRole("button", {name: "Reload"}).click();
      await expect(page.getByRole("button", {
        name: "Send all open (1) to replacement",
      })).toBeEnabled();
      expect((await replacement.client.fetch(
        `/api/v1/agents/${replacement.agentId}/disconnect`,
        {method: "POST"},
      )).status).toBe(204);
      const restarted = await connectAgent(fixture, {
        evidence: "native",
        key: "snd-002-restarted",
        name: "replacement",
      });
      expect(restarted.agentId).not.toBe(replacement.agentId);
      await expect(page.getByText("replacement disconnected — pick another"))
        .toHaveCount(0, {timeout: 20_000});
      await expect(page.getByRole("button", {
        name: "Send all open (1) to replacement",
      })).toBeEnabled();
      await expect.poll(rememberedDestination).toBeNull();
      expect(first.id).toMatch(/^cmt_/u);
      expect(restarted.agentId).toMatch(/^agt_/u);
    } finally {
      await stopSendFixture(fixture);
    }
  });
});

test("SND-002-B SND-002-F: two same-name sessions require a folder choice, and a disconnect cannot redirect the send", async ({browser}) => {
  const fixture = await startSendFixture(browser);
  const {page} = fixture;
  const gate = Promise.withResolvers<void>();
  try {
    const {body} = await publishNew(fixture.server, fixture.installation, {
      accessSetting: "account_required", content: fixtureHtml, idempotencyKey: "send-same-name-markup",
    });
    const thread = await createThreadOverApi(fixture, {
      artifactId: body.artifact.id, versionId: body.version.id, body: "Review the legend.",
      idempotencyKey: "send-same-name-thread",
    });
    const selected = await connectAgent(fixture, {key: "send-same-01", name: "coast", directory: "/field/east"});
    const other = await connectAgent(fixture, {key: "send-same-02", name: "coast", directory: "/field/west"});
    const owner = new ApiClient(fixture.server, fixture.installation.apiToken);
    const sends = async () => dispatchPageSchema.parse((await (await owner.listDispatches("prj_default")).json())).items;
    const url = new URL(body.links.review);
    url.searchParams.delete("view");
    await page.route("**/api/v1/agents", async (route) => {
      await gate.promise;
      return route.continue();
    });
    await page.goto(url.href);
    await expect(page.getByText("Checking agents…")).toBeVisible();
    await expect(page.getByRole("button", {name: /^Send/u})).toHaveCount(0);
    gate.resolve();
    const options = page.getByRole("button", {name: "Choose agent or send with a note"}).first();
    await options.click();
    const east = page.getByRole("button", {name: "coast /field/east Choose"});
    const west = page.getByRole("button", {name: "coast /field/west Choose"});
    await expect(west).toBeInViewport({ratio: 1});
    await east.click();
    const primary = page.getByRole("button", {name: "Send all open (1) to coast · /field/east"});
    await expect(primary).toBeEnabled();
    await expect(page.getByRole("button", {name: "Send to coast · /field/east"})).toBeEnabled();
    expect(await sends()).toHaveLength(0);
    // The menu still shows the last presence response, but this registration
    // has disappeared. Do not silently substitute the other folder.
    expect((await selected.client.fetch(
      `/api/v1/agents/${selected.agentId}/disconnect`, {method: "POST"},
    )).status).toBe(204);
    await primary.click();
    await expect(page.getByText(/coast is no longer available/u)).toBeVisible();
    await expect(page.getByRole("button", {name: "Send all open (1) to coast"})).toBeDisabled();
    expect(await sends()).toHaveLength(0);
    await options.click();
    await page.getByRole("button", {name: "coast /field/west Send"}).click();
    await expect(page.getByText("Sent 1 thread to coast")).toBeVisible();
    await expect(page.getByText("Nothing open to send.")).toBeVisible();
    await expect(page.getByRole("button", {name: "Send all open (0) to coast"})).toBeDisabled();
    const deliveries = await sends();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.agentId).toBe(other.agentId);
    expect(deliveries[0]?.threadIds).toEqual([thread.id]);
  } finally {
    gate.resolve();
    await stopSendFixture(fixture);
  }
});
