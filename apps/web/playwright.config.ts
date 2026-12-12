import { defineConfig } from "@playwright/test";
const baseURL = "http://127.0.0.1:3274";
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "tablet", use: { viewport: { width: 820, height: 1024 } } },
    {
      name: "phone",
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      },
    },
  ],
  webServer: {
    command: "pnpm start -H 127.0.0.1 -p 3274",
    url: baseURL,
    reuseExistingServer: false,
  },
});
