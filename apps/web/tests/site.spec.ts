import { test, expect } from "@playwright/test";
test("real captures, close-ups and the desktop gallery", async ({ page }) => {
  await page.goto("/");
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
  await expect(page.locator("#zoom")).toContainText("Review");
  await page.keyboard.press("Escape");
  await expect(page.locator("#zoom")).toBeHidden();
});
test("the inline Taskly IDE keeps the real plan when expanded and shows review", async ({
  page,
}) => {
  await page.goto("/");
  const app = page.frameLocator(".hero-app iframe");
  await expect(app.locator(".vx-app")).toBeVisible({ timeout: 15000 });
  await expect(app.getByText("Answer and plan")).toBeVisible({
    timeout: 15000,
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("link", { name: "Try the IDE" }).click();
  const viewport = page.locator(".desktop-scroll:visible");
  const panes = page.getByRole("group", { name: "Jump to an IDE pane" });
  if (await panes.isVisible()) {
    const position = () => viewport.evaluate((el) => el.scrollLeft);
    await expect(app.getByText("Before I plan")).toBeInViewport({
      ratio: 0.95,
    });
    // The page glides to the demo: a click aimed at a moving button can miss it.
    let y = -1;
    await expect
      .poll(async () => {
        const was = y;
        y = await page.evaluate(() => window.scrollY);
        return y > 0 && y === was;
      })
      .toBe(true);
    await panes.getByRole("button", { name: "Files" }).click();
    await expect.poll(position).toBe(0);
    // A resize, like a phone's address bar sliding away, keeps the picked pane.
    const size = page.viewportSize()!;
    await page.setViewportSize({ ...size, width: size.width - 8 });
    await page.waitForTimeout(100);
    expect(await position()).toBe(0);
    await page.setViewportSize(size);
    await expect.poll(position).toBe(0);
    await panes.getByRole("button", { name: "Agent" }).click();
    await expect.poll(position).toBeGreaterThan(0);
  }
  await app.getByText("Answer and plan").click();
  await expect(app.getByText("Approve plan")).toBeVisible({ timeout: 15000 });
  const active = page.locator(".demo-steps [aria-current]");
  await expect(active).toHaveText("Plan");
  await page.getByRole("button", { name: "Expand IDE" }).click();
  await expect(page.locator(".embedded:modal")).toBeVisible();
  await expect(app.getByText("Approve plan")).toBeVisible();
  await page.getByRole("button", { name: "Restore inline IDE" }).click();
  await app.getByText("Approve plan").click();
  await expect(active).toHaveText("Review");
  const confirm = app.getByRole("button", { name: /Confirm normalizeEmail/ });
  await expect(confirm).toBeInViewport({ ratio: 0.9 });
  await confirm.click();
  await page.getByRole("button", { name: "Restart sample" }).click();
  await expect(active).toHaveText("Answer");
  await expect(app.getByText("Before I plan")).toBeVisible({ timeout: 15000 });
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
    page.frameLocator("dialog:modal iframe").locator(".vx-tour-note").first(),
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
  await page.getByRole("button", { name: "Roll the cat’s yarn" }).click();
  await expect(page.locator(".play .speech")).toContainText("yarn is mine");
  await page.getByRole("link", { name: "Setup", exact: true }).click();
  await page.getByRole("button", { name: "Claude Code" }).click();
  await expect(page.locator("#providers + .commands")).toContainText(
    "claude auth login",
  );
});
for (const route of ["/", "/get-started", "/download"])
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
  await guide.getByText("Bring your own keys").click();
  await expect(guide.getByText(/Google AI Studio/)).toBeVisible();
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
  const angler = page.getByRole("button", { name: "Go fishing with the cat" });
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
  await expect(page.locator("iframe")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("one waterfall feeds the lake above the lanterns and the cave", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".torrent")).toHaveCount(1);
  const alignment = () =>
    page.locator(".valley").evaluate((el) => {
      const stream = el.querySelector(".torrent")!.getBoundingClientRect();
      const lake = el.querySelector(".basin")!.getBoundingClientRect();
      return Math.abs(stream.bottom - lake.top - lake.height * 0.64);
    });
  expect(await alignment()).toBeLessThan(1);
  await page.getByText("What if a model fills up?").click();
  expect(await alignment()).toBeLessThan(1);
  for (const [name, initial] of [
    ["Light the cliff lantern", true],
    ["Illuminate the amber vein", false],
    ["Light the cave lantern", true],
  ] as const) {
    const control = page.getByRole("button", { name });
    await expect(control).toHaveAttribute("aria-pressed", String(initial));
    await control.click();
    await expect(control).toHaveAttribute("aria-pressed", String(!initial));
  }
  await page.getByRole("link", { name: /Back to top/ }).click();
  await expect(page.locator("h1")).toBeInViewport();
});

test("the rock bank spans the shoreline and the cave opens onto Veeria", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const bank = page.locator(".bedrock");
  expect(
    await bank.evaluate((el) => {
      const shore = document
        .querySelector("#lake")!
        .getBoundingClientRect().bottom;
      const { top, bottom } = el.getBoundingClientRect();
      return top < shore && bottom > shore;
    }),
  ).toBe(true);

  const cave = page.locator("#cave");
  const sky = cave.locator(".sky-name");
  const rim = cave.locator(".rim");
  const reduced = await page.evaluate(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const travel = (fraction: number) =>
    cave.evaluate((el, t) => {
      const top = el.getBoundingClientRect().top + scrollY;
      scrollTo({
        top: top + t * (el.clientHeight - innerHeight),
        behavior: "instant",
      });
    }, fraction);
  await travel(0);
  await expect(sky).toHaveText("Veeria");
  if (reduced) {
    await expect(rim).toHaveCSS("transform", "none");
    await expect(sky).toHaveCSS("opacity", "1");
    expect(await cave.evaluate((el) => el.clientHeight <= innerHeight)).toBe(
      true,
    );
  } else {
    await expect(sky).toHaveCSS("opacity", "0");
    await travel(0.33);
    await expect
      .poll(() =>
        cave.evaluate((el) => {
          const width = (s: string) =>
            el.querySelector(s)!.getBoundingClientRect().width;
          return width(".rim") / width(".arch");
        }),
      )
      .toBeGreaterThan(1.1);
    await travel(1);
    await expect(rim).toHaveCSS("opacity", "0");
    await expect(sky).toHaveCSS("opacity", "1");
    await expect(sky).toBeInViewport({ ratio: 0.99 });
    await expect(rim).toHaveAttribute("inert", "");
    await travel(0);
    await expect(sky).toHaveCSS("opacity", "0");
    await expect(rim).not.toHaveAttribute("inert", "");
    await expect(
      page.getByRole("button", { name: "Light the cave lantern" }),
    ).toBeInViewport();
  }
});

test("Lenis smooths wheel input over the inline IDE and respects reduced motion", async ({
  page,
}) => {
  await page.goto("/");
  const frame = page.locator(".hero-app iframe");
  await expect(frame).toBeVisible({ timeout: 15000 });
  await frame.evaluate((el) =>
    el.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  const start = await page.evaluate(() => scrollY);
  const reduced = await page.evaluate(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const root = page.locator("html");
  if (reduced) await expect(root).not.toContainClass("lenis");
  else await expect(root).toContainClass("lenis");
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.evaluate(() => {
    // Observe the first actual movement, even when the test runner is slow.
    const start = scrollY;
    const first = () => {
      if (scrollY === start) return;
      document.body.dataset.firstDelta = String(scrollY - start);
      removeEventListener("scroll", first);
    };
    addEventListener("scroll", first);
  });
  await page.mouse.wheel(0, 360);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(start + 360);
  const first = Number(
    await page.locator("body").getAttribute("data-first-delta"),
  );
  expect(first).toBeGreaterThan(0);
  if (reduced) expect(first).toBe(360);
  else expect(first).toBeLessThan(360);
  await page.emulateMedia({
    reducedMotion: reduced ? "no-preference" : "reduce",
  });
  if (reduced) await expect(root).toContainClass("lenis");
  else await expect(root).not.toContainClass("lenis");
});

test("downloads ask for a tester email first", async ({ page }) => {
  await page.goto("/download");
  const gate = page.locator("#tester");
  await expect(gate).toContainText("early testing phase");
  await expect(gate).toContainText("doesn’t create an account");
  await expect(page.locator("#macos")).toHaveCount(0);
  await gate.getByLabel("Your email").fill("not-an-email@");
  await gate.getByRole("button", { name: "Show downloads" }).click();
  await expect(page.locator("#macos")).toHaveCount(0);
});

test("hero download leads to installers and signing notes", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: "veeria_tester", value: "1", url: baseURL! },
  ]);
  await page.goto("/");
  await page.locator(".intro").getByRole("link", { name: "Download" }).click();
  await expect(page).toHaveURL(/\/download$/);
  await expect(page.locator("#macos")).toContainText("notarized");
  await expect(page.locator("#windows")).toContainText("SmartScreen");
  await expect(page.locator("#linux")).toContainText("not signed");
});
