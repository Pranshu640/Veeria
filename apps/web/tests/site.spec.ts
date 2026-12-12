import { test, expect } from "@playwright/test";
test("real captures, close-ups and the desktop gallery", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("iframe")).toHaveCount(0);
  const sample = page.getByRole("region", {
    name: "Interactive Veeria review sample",
  });
  await expect(sample.locator('img[src^="/tour/"]')).toHaveCount(0);
  await sample.getByRole("button", { name: "Why pause here?" }).click();
  await expect(
    sample.getByText("Review cookie settings", { exact: false }),
  ).toBeVisible();
  await sample.getByRole("button", { name: "Accept change" }).click();
  await sample.getByRole("button", { name: "Go to next decision" }).click();
  await sample.getByRole("button", { name: "Confirm function" }).click();
  await sample.getByRole("button", { name: "Finish sample review" }).click();
  await expect(sample.getByText("Example review complete")).toBeVisible();
  await sample.getByRole("button", { name: "Restart review" }).click();
  await expect(sample.getByText("2 decisions left")).toBeVisible();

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
  await page.getByRole("button", { name: "Open the full IDE sample" }).click();
  const app = page.frameLocator("iframe");
  await expect(app.locator(".vx-app")).toBeVisible({ timeout: 15000 });
  await expect(app.getByText("Answer and plan")).toBeVisible({
    timeout: 15000,
  });
  const viewport = page.locator(".desktop-scroll:visible");
  const panes = page.getByRole("group", { name: "Jump to an IDE pane" });
  if (await panes.isVisible()) {
    const position = () => viewport.evaluate((el) => el.scrollLeft);
    await expect(app.getByText("Before I plan")).toBeInViewport({
      ratio: 0.95,
    });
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
  await page.getByRole("button", { name: "Start a session" }).click();
  await expect(page.locator(".flow-detail")).toContainText("both paths");
  await page.getByRole("button", { name: "Show a hint" }).click();
  await expect(page.locator(".coach-line")).toContainText("postLogin");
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
  await expect(page.locator(".play .speech")).toContainText("yarn is mine");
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

test("free AI explains limits, backup keys and engine access", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Start with free AI." }).click();
  const guide = page.locator("#free-ai");
  await expect(
    guide.getByText(/free models work out of the box/),
  ).toBeVisible();
  await guide.getByText("What if a model fills up?").click();
  await expect(guide.getByText(/shared allowance/)).toBeVisible();
  await guide.getByText("Add OpenRouter or Groq").click();
  await expect(guide.getByText(/OpenRouter key/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Explore the engine/ }),
  ).toHaveAttribute("href", /\/crates\/veeria-engine$/);
  await guide.getByRole("link", { name: /Set up free AI/ }).click();
  await expect(page).toHaveURL(/get-started#free-ai$/);
  await expect(guide.getByText(/OpenRouter key/)).toBeVisible();
});

test("Lumi fishes, the fire changes the sky and the scene respects reduced motion", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const angler = page.getByRole("button", { name: "Fish with Lumi" });
  await angler.click();
  await expect(angler.locator(".trout")).toBeVisible();
  await angler.click();
  await expect(angler.locator(".trout")).toBeHidden();
  const fire = page.getByRole("button", { name: /at the campfire/ });
  await fire.click();
  await expect(page.locator("html")).toHaveAttribute("data-night", "");
  const reduced = await page.evaluate(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  await expect(angler.locator(".frames")).toHaveCSS(
    "animation-name",
    reduced ? "none" : "flipbook",
  );
  await expect(fire.locator("path").first()).toHaveCSS(
    "animation-name",
    reduced ? "none" : "blaze",
  );
  if (reduced)
    await expect(page.locator(".near-bank")).toHaveCSS("transform", "none");
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("waterfalls still meet their pools and the lake when the guide reflows", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const checkLandings = async () => {
    const { ends, targets, clearance } = await page
      .locator(".valley")
      .evaluate((valley) => {
        const rect = (selector: string) =>
          valley.querySelector(selector)!.getBoundingClientRect();
        const drops = Array.from(valley.querySelectorAll(".torrent"), (el) =>
          el.getBoundingClientRect(),
        );
        const lake = rect(".basin");
        return {
          ends: drops.map((drop) => drop.bottom),
          targets: [rect(".upper"), rect(".lower")]
            .map((pool) => pool.top + (pool.height * 80) / 170)
            .concat(lake.top + lake.height * 0.64),
          clearance: Math.min(
            rect("#free-ai").left - drops[1].right,
            rect(".risk").left - drops[2].right,
          ),
        };
      });
    expect(ends).toHaveLength(3);
    ends.forEach((end, i) =>
      expect(Math.abs(end - targets[i])).toBeLessThan(1),
    );
    expect(clearance).toBeGreaterThan(0);
  };
  await checkLandings();
  await page.getByText("Start without an API key").click();
  await checkLandings();
  await page.getByText("What if a model fills up?").click();
  await checkLandings();
});
