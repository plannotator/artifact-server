import {AxeBuilder} from "@axe-core/playwright";
import {expect, type Locator, type Page, test} from "@playwright/test";

import {publishNew} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

// Settings dialogs share one popup whose close button sits over its top right corner. The header beside it ends short
// of the button, so a title or description long enough to reach the corner wraps before it. The Issue API key dialog
// keeps its form in a scroll area, and each field's keyboard focus indicator shows whole inside that area while the
// fields keep the title's left edge.

interface Box {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

const viewports = [
  {height: 844, width: 390},
  {height: 900, width: 1440},
] as const;

test.describe("Settings dialog layout", () => {
  for (const viewport of viewports) {
    for (const theme of ["dark", "light"] as const) {
      test(`ADM-006-B: at ${viewport.width} px in the ${theme} theme the Issue API key dialog clears its close button and shows each focus indicator whole`, async ({browser}) => {
        const fixture = await startBrowserFixture(browser);
        try {
          const page = fixture.page;
          await page.setViewportSize(viewport);
          // A phone keeps the catalog that the sign-in helper waits for closed, so the API keys heading confirms it.
          await localLogin(fixture, false);
          await page.goto(`${fixture.server.baseUrl}/review/settings/api-keys`);
          await expect(page.getByRole("heading", {exact: true, level: 1, name: "API keys"})).toBeVisible();
          if (theme === "light") {
            await page.getByRole("button", {exact: true, name: "Use light theme"}).click();
            await expect(page.locator("html")).not.toHaveClass(/\bdark\b/u);
          } else {
            await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
          }
          await page.getByRole("button", {name: "Issue API key"}).click();
          const dialog = page.getByRole("dialog", {name: "Issue API key"});
          await expect(dialog).toBeVisible();
          await settled(dialog);
          await expectHeaderClearOfClose(dialog);

          // The dialog focuses Name when it opens, and the Tab key reaches the other fields in this order.
          const titleLeft = (await box(dialog.getByRole("heading", {name: "Issue API key"}))).left;
          const fields = [
            dialog.getByRole("textbox", {exact: true, name: "Name"}),
            dialog.getByLabel("Expires at", {exact: true}),
            dialog.getByLabel("Owner", {exact: true}),
            dialog.getByRole("checkbox", {name: /Read artifacts/u}),
          ];
          for (const field of fields) {
            // Each field is measured with focus on it, so the fields go one at a time.
            // eslint-disable-next-line no-await-in-loop
            await tabTo(page, field);
            // eslint-disable-next-line no-await-in-loop
            await settled(field);
            // eslint-disable-next-line no-await-in-loop
            const focus = await focusIndicator(field);
            expect(focus.visible).toBe(true);
            expect(focus.reach).toBeGreaterThanOrEqual(2);
            expect(outside(focus.indicator, focus.clip)).toEqual([]);
          }
          const leftEdges = await Promise.all([
            ...fields.slice(0, 3),
            dialog.locator("label").filter({hasText: "Read artifacts"}),
          ].map(async (element) => (await box(element)).left));
          for (const left of leftEdges) {
            expect(left).toBeCloseTo(titleLeft, 1);
          }

          const accessibility = await new AxeBuilder({page})
            .include('[role="dialog"]')
            .withTags(["wcag2a", "wcag2aa"])
            .analyze();
          expect(accessibility.violations).toEqual([]);
        } finally {
          await stopBrowserFixture(fixture);
        }
      });
    }
  }

  test("ADM-006-B: at 390 px the public links confirmation wraps its title before the close button", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const page = fixture.page;
      await page.setViewportSize(viewports[0]);
      for (const name of ["First", "Second"]) {
        // eslint-disable-next-line no-await-in-loop
        await publishNew(fixture.server, fixture.installation, {
          accessSetting: "public_link",
          content: `${name.toLowerCase()} dialog layout bytes`,
          idempotencyKey: `dialog-layout-${name.toLowerCase()}`,
          name: `${name} public link`,
        });
      }
      await localLogin(fixture, false);
      await page.goto(`${fixture.server.baseUrl}/review/settings/public-links`);
      await expect(page.getByRole("heading", {exact: true, level: 1, name: "Public links"})).toBeVisible();
      await page.getByRole("checkbox", {name: "Select First public link"}).click();
      await page.getByRole("checkbox", {name: "Select Second public link"}).click();
      await page.getByRole("button", {name: "Make 2 private"}).click();
      const dialog = page.getByRole("dialog", {name: "Make 2 public links private?"});
      await expect(dialog).toBeVisible();
      await settled(dialog);

      const close = await box(dialog.getByRole("button", {name: "Close"}));
      const lines = await textLines(dialog.getByRole("heading", {name: "Make 2 public links private?"}));
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.filter((line) => intersects(close, line))).toEqual([]);
      await expectHeaderClearOfClose(dialog);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});

/** The box the header lays its text out in, inside its padding, ends short of the close button. */
async function expectHeaderClearOfClose(dialog: Locator): Promise<void> {
  const close = await box(dialog.getByRole("button", {name: "Close"}));
  const header = await dialog.locator('[data-slot="dialog-header"]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      bottom: rect.bottom - Number.parseFloat(style.paddingBottom),
      left: rect.left + Number.parseFloat(style.paddingLeft),
      right: rect.right - Number.parseFloat(style.paddingRight),
      top: rect.top + Number.parseFloat(style.paddingTop),
    };
  });
  expect(intersects(close, header)).toBe(false);
}

/**
 * A dialog zooms in as it opens and a focus ring grows as a field takes focus, so measurements wait for those
 * animations to end. An animation that never ends, or one that is cancelled, does not hold the wait.
 */
async function settled(locator: Locator): Promise<void> {
  await locator.evaluate((element) => Promise.all(element.getAnimations({subtree: true})
    .filter((animation) => animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
    .map((animation) => animation.finished.catch(() => animation))));
}

/** Presses Tab until the field holds focus. A date and time field takes one press for each of its parts. */
async function tabTo(page: Page, field: Locator): Promise<void> {
  let presses = 0;
  // eslint-disable-next-line no-await-in-loop
  while (!(await field.evaluate((element) => element === document.activeElement))) {
    if (presses === 20) throw new Error("The Tab key never reached the field.");
    // eslint-disable-next-line no-await-in-loop
    await page.keyboard.press("Tab");
    presses += 1;
  }
}

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {bottom: rect.bottom, left: rect.left, right: rect.right, top: rect.top};
  });
}

/** The boxes of an element's text, one for each line or inline run, which is what a reader sees covered or not. */
async function textLines(locator: Locator): Promise<readonly Box[]> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return [...range.getClientRects()]
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({bottom: rect.bottom, left: rect.left, right: rect.right, top: rect.top}));
  });
}

/**
 * How far a focused field's indicator reaches outside it, whether drawn as an outline with its offset or as a box
 * shadow ring, and the visible box of the nearest ancestor that clips it.
 */
async function focusIndicator(locator: Locator): Promise<{
  readonly clip: Box;
  readonly indicator: Box;
  readonly reach: number;
  readonly visible: boolean;
}> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const outline = style.outlineStyle === "none"
      ? 0
      : Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    // A ring is an outer shadow with no offset or blur whose spread is its width. Shadows split on the commas outside
    // their colors' parentheses, and the last length in each is its spread.
    const rings = style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/u)
      .filter((shadow) => !shadow.includes("inset") && !/rgba?\([^)]*[,/] ?0\)|transparent/u.test(shadow))
      .map((shadow) => Number.parseFloat(shadow.trim().split(" ").at(-1) ?? "0"));
    const reach = Math.max(0, outline, ...rings);
    const rect = element.getBoundingClientRect();
    let ancestor = element.parentElement;
    while (ancestor !== null && getComputedStyle(ancestor).overflowX === "visible") {
      ancestor = ancestor.parentElement;
    }
    if (ancestor === null) throw new Error("No ancestor clips the field.");
    const clip = ancestor.getBoundingClientRect();
    const clipLeft = clip.left + ancestor.clientLeft;
    const clipTop = clip.top + ancestor.clientTop;
    return {
      clip: {bottom: clipTop + ancestor.clientHeight, left: clipLeft, right: clipLeft + ancestor.clientWidth, top: clipTop},
      indicator: {bottom: rect.bottom + reach, left: rect.left - reach, right: rect.right + reach, top: rect.top - reach},
      reach,
      visible: element.matches(":focus-visible"),
    };
  });
}

/** The sides on which `inner` reaches past `outer`, allowing for a hundredth of a pixel of rounding. */
function outside(inner: Box, outer: Box): readonly string[] {
  return [
    ...(inner.left < outer.left - 0.01 ? ["left"] : []),
    ...(inner.top < outer.top - 0.01 ? ["top"] : []),
    ...(inner.right > outer.right + 0.01 ? ["right"] : []),
    ...(inner.bottom > outer.bottom + 0.01 ? ["bottom"] : []),
  ];
}

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
