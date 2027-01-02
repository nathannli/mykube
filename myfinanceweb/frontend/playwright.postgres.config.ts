// Integration tests: React build + real Flask server + disposable Postgres on 127.0.0.1:5434 (see app/test_server.py).
// Run `npm run build` first.
import { resolvePythonCommand } from "./playwright-python";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.MYFINANCEWEB_INTEGRATION_PORT ?? "18001");
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./integration",
  // Playwright empties its output folder, so this one is not shared with the E2E suite.
  outputDir: "./test-results/postgres",
  // All tests share one database, and each test resets it.
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    browserName: "chromium",
    screenshot: "only-on-failure",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
  },
  webServer: {
    command: `${resolvePythonCommand()} integration/postgres_server.py`,
    cwd: frontendDir,
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      ...(process.env as Record<string, string>),
      PORT: String(port),
      SITE_DIR: path.resolve(process.env.MYFINANCEWEB_SITE_DIR ?? path.join(frontendDir, "dist")),
    },
  },
});
