import { test, expect } from "@playwright/test";
test("real captures, close-ups and the desktop gallery", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.locator(".camera img")).toHaveAttribute(
    "src",
    "/tour/review.png",
  );
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.locator(".camera img")).toHaveAttribute(
    "src",
    "/tour/plan.png",
  );
  await page.getByRole("button", { name: "Show full app" }).click();
  await page.getByRole("button", { name: "Enlarge desktop capture" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog")).toContainText("Review");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
test("the desktop sample launches on demand and offers the real plan", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Try the IDE" }).click();
  const app = page.frameLocator("iframe");
  await expect(app.locator(".vx-app")).toBeVisible({ timeout: 15000 });
  await expect(app.getByText("Answer and plan")).toBeVisible({
    timeout: 15000,
  });
  const viewport = page.locator(".desktop-scroll:visible");
  const panes = page.getByRole("group", { name: "Jump to an IDE pane" });
  if (await panes.isVisible()) {
    const position = () => viewport.evaluate((el) => el.scrollLeft);
    await expect(app.getByText("Before I plan")).toBeInViewport({ ratio: 0.95 });
    await panes.getByRole("button", { name: "Files" }).click();
    await expect.poll(position).toBe(0);
    await panes.getByRole("button", { name: "Lumi" }).click();
    await expect.poll(position).toBeGreaterThan(0);
  }
  await app.getByText("Answer and plan").click();
  await expect(app.getByText("Approve plan")).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: "Close sample" }).click();
  await expect(page.locator("iframe")).toHaveCount(0);
});
test("visual story and walkthrough", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Mechanical", exact: true }).click();
  await expect(page.locator(".tier-copy")).toContainText("automatically");
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(
    page.locator(".path-item p:visible, .mobile-path:visible"),
  ).toContainText("server");
  await page
    .getByRole("button", { name: "Highlight A session starts" })
    .click();
  await expect(
    page.locator(".path-item p:visible, .mobile-path:visible"),
  ).toContainText("both");
  await page.getByRole("button", { name: "Lumi writes it" }).click();
  await expect(page.locator(".lesson img")).toHaveAttribute(
    "src",
    "/tour/review.png",
  );
  await page.getByRole("button", { name: "Walk through Taskly" }).click();
  await expect(
    page.frameLocator("iframe").locator(".vx-tour-note").first(),
  ).toBeVisible({ timeout: 15000 });
});
test("sun and navbar share the theme, Lumi reacts, and setup is reachable", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Switch between sunrise and moonlight" })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-night", "");
  await page.getByRole("button", { name: "Toggle day or night" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-night");
  await page.getByRole("button", { name: "Roll Lumi’s yarn" }).click();
  await expect(page.locator(".play .speech")).toContainText("keyboard");
  await page.getByRole("link", { name: "Build for macOS" }).click();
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
