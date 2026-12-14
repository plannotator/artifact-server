import {AxeBuilder} from "@axe-core/playwright";
import {expect, test, type BrowserContext} from "@playwright/test";
import {z} from "zod";

import {signInAdministrator} from "../support/agent-dispatch.js";
import {
  insertMemberSession,
  type MemberSessionCookies,
} from "../support/member-session.js";
import {startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

const issuedKeySchema = z.object({
  apiKey: z.object({id: z.string()}),
  token: z.string().startsWith("as_key_"),
});

test.describe("member API keys", () => {
  test("a signed-in member sees only their own keys, rotates one, and gets an administrator-issues empty state", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    try {
      const {baseUrl} = fixture.server;
      const administrator = await signInAdministrator(fixture.server, fixture.installation);
      const administratorHeaders = new Headers({
        "Content-Type": "application/json",
        Cookie: administrator.header,
        Origin: baseUrl,
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
        "X-CSRF-Token": administrator.csrf,
      });
      const admit = async (displayName: string, email: string) => {
        const response = await fetch(`${baseUrl}/api/v1/members`, {
          body: JSON.stringify({displayName, email, role: "member"}),
          headers: administratorHeaders,
          method: "POST",
        });
        expect(response.status).toBe(201);
        return z.object({member: z.object({id: z.string()})})
          .parse(await response.json()).member.id;
      };
      const issue = async (name: string, memberId?: string) => {
        const common = {
          capabilities: ["artifact:read"],
          expiresAt: "2099-01-01T00:00:00.000Z",
          name,
        };
        const response = await fetch(`${baseUrl}/api/v1/api-keys`, {
          body: JSON.stringify(
            memberId === undefined ? common : {...common, memberId},
          ),
          headers: administratorHeaders,
          method: "POST",
        });
        expect(response.status).toBe(201);
        return issuedKeySchema.parse(await response.json());
      };
      const adaId = await admit("Ada", "ada@example.test");
      const graceId = await admit("Grace", "grace@example.test");
      const adaKey = await issue("Ada laptop", adaId);
      await issue("Release bot");

      await useMemberSession(fixture.context, baseUrl, insertMemberSession(
        fixture.installation,
        adaId,
      ));
      const page = fixture.page;
      await page.goto(`${baseUrl}/review/settings/api-keys`);
      await expect(page.getByRole("heading", {exact: true, name: "API keys"})).toBeVisible();
      await expect(page.getByText("Your account", {exact: true})).toBeVisible();
      const navigation = page.getByRole("navigation", {name: "Settings"});
      await expect(navigation.getByRole("link", {name: "API keys"})).toBeVisible();
      await expect(navigation.getByRole("link", {name: "Members"})).toHaveCount(0);
      await expect(navigation.getByRole("link", {name: "Public links"})).toHaveCount(0);
      await expect(page.getByRole("button", {name: "Issue API key"})).toHaveCount(0);
      await expect(page.getByRole("article").filter({hasText: "Release bot"})).toHaveCount(0);

      const keyCard = page.getByRole("article").filter({hasText: "Ada laptop"});
      await expect(keyCard).toHaveCount(1);
      await expect(keyCard.getByRole("button", {name: "Revoke"})).toHaveCount(0);
      await keyCard.getByRole("button", {name: "Rotate"}).click();
      const rotation = page.getByRole("dialog", {name: "Rotate API key"});
      await expect(rotation).toContainText("Ada laptop");
      await expect(rotation).toContainText("stop working immediately");
      await rotation.getByRole("button", {name: "Cancel"}).click();
      await expect(keyCard).toHaveCount(1);
      await keyCard.getByRole("button", {name: "Rotate"}).click();
      await rotation.getByRole("button", {name: "Rotate API key"}).click();
      const secret = page.locator("code").filter({hasText: "as_key_"});
      await expect(secret).toBeVisible();
      expect((await secret.textContent()) === adaKey.token).toBe(false);
      await page.getByRole("button", {name: "I stored it"}).click();
      await expect(page.getByRole("article").filter({hasText: "Ada laptop"})).toHaveCount(2);
      await expect(page.getByText("Revoked", {exact: true})).toHaveCount(1);
      const accessibility = await new AxeBuilder({page})
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(accessibility.violations).toEqual([]);

      await fixture.context.clearCookies();
      await useMemberSession(fixture.context, baseUrl, insertMemberSession(
        fixture.installation,
        graceId,
      ));
      await page.goto(`${baseUrl}/review/settings/api-keys`);
      await expect(page.getByText("No API keys issued to you")).toBeVisible();
      await expect(page.getByText(/An administrator issues API keys\./u)).toBeVisible();
      await expect(page.getByRole("article")).toHaveCount(0);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});

async function useMemberSession(
  context: BrowserContext,
  baseUrl: string,
  cookies: MemberSessionCookies,
): Promise<void> {
  await context.addCookies([
    {httpOnly: true, name: "artifact_session", sameSite: "Lax", url: baseUrl, value: cookies.session},
    {httpOnly: false, name: "artifact_csrf", sameSite: "Lax", url: baseUrl, value: cookies.csrf},
  ]);
}
