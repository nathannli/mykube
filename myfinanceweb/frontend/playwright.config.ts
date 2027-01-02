import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.MYFINANCEWEB_E2E_PORT ?? "18000");
const baseURL = `http://127.0.0.1:${port}`;
const target = process.env.MYFINANCEWEB_TARGET ?? "legacy";

function resolveSiteDir(): string {
  if (process.env.MYFINANCEWEB_SITE_DIR) {
    return path.resolve(process.env.MYFINANCEWEB_SITE_DIR);
  }
  if (target === "react") {
    return path.join(frontendDir, "dist");
  }
  if (target === "legacy") {
    return path.resolve(frontendDir, "../site");
  }
  throw new Error(`Unknown MYFINANCEWEB_TARGET "${target}". Use "legacy", "react", or MYFINANCEWEB_SITE_DIR.`);
}

function resolvePythonCommand(): string {
  if (process.env.MYFINANCEWEB_PYTHON) {
    return process.env.MYFINANCEWEB_PYTHON;
  }
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["-c", "import flask, psycopg"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try next candidate or uv fallback.
    }
  }
  return "uv run --no-project --python 3.13 --with-requirements ../app/requirements.txt python";
}

const siteDir = resolveSiteDir();
const serverCommand = `${resolvePythonCommand()} e2e/fixture_server.py`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: { browserName: "chromium", viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: serverCommand,
    cwd: frontendDir,
    url: `${baseURL}/`,
    reuseExistingServer: process.env.MYFINANCEWEB_REUSE_SERVER === "1",
    timeout: 60_000,
    env: {
      ...process.env,
      PORT: String(port),
      SITE_DIR: siteDir,
    },
  },
});
