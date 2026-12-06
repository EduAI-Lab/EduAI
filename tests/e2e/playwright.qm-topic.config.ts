import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
export default defineConfig({
  ...base,
  use: { ...base.use, extraHTTPHeaders: {} },
  testDir: "./topic-files",
  workers: 1,
  timeout: 90000,
  reporter: [["list"]],
  outputDir: "../../artifacts/qm-topic-playwright-results",
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
      },
    },
  ],
});
