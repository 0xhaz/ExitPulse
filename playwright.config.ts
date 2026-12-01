import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
process.env.PLAYWRIGHT_BROWSERS_PATH ||= resolve(".cache/ms-playwright");
const baseURL = process.env.PREVIEW_URL || "http://127.0.0.1:5188";
export default defineConfig({
  testDir: "tests",
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL,
    headless: true,
    channel: process.platform === "darwin" ? "chrome" : undefined,
    viewport: { width: 1440, height: 1050 },
    screenshot: "off",
    trace: "retain-on-failure",
  },
  webServer: process.env.PREVIEW_URL
    ? undefined
    : {
        command: "pnpm --filter @exitpulse/web dev --mode anvil --port 5188 --strictPort",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
      },
  reporter: "list",
});
