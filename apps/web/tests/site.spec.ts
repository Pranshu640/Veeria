import { test, expect } from "@playwright/test";
test("review, coach and timeline stay in sync", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.locator("h1")).toContainText("Ship code you");
  await page.getByRole("link", { name: "Try the demo" }).click();
  await page.getByRole("button", { name: "Ask why" }).click();
  await expect(page.locator("#explanation")).toContainText("ignores");
  const tabs = page.locator("#tabs");
  await tabs.getByRole("button", { name: /Login.tsx/ }).click();
  await page.locator("#reject").click();
  await tabs.getByRole("button", { name: /session.test.ts/ }).click();
  await page.locator("#accept").click();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page.getByLabel("Session days expression").fill("remember ? 30 : 1");
  await page.getByRole("button", { name: "Check & apply" }).click();
  await page.getByRole("link", { name: /Trace the fix/ }).click();
  await expect(page.locator("#result")).toContainText("Sample tests pass");
  await expect(page.locator("#sessionState")).toHaveText("Sign-in required");
  await page.getByRole("checkbox").check();
  await expect(page.locator("#sessionState")).toHaveText("Still signed in");
  await page.getByRole("button", { name: /Jump to expiry/ }).click();
  await expect(page.locator("#sessionState")).toHaveText("Sign-in required");
  await page.getByRole("button", { name: "Restart demo" }).click();
  await expect(page.locator("#answer")).toHaveValue("");
  expect(errors).toEqual([]);
});
test("focus, tour, theme and setup", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Expand review" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Enlarge screenshot" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog")).toContainText("Review");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Toggle day/ }).click();
  await page.getByRole("link", { name: "Build for macOS" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-night", "");
  await page.getByRole("button", { name: "Claude Code" }).click();
  await expect(page.locator("#providers + .commands")).toContainText(
    "claude auth login",
  );
});
for (const route of ["/", "/get-started"])
  test("no page overflow at " + route, async ({ page }) => {
    await page.goto(route);
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
