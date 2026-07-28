import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

// E2E config for the two highest-stakes flows (upload->generate->completed
// package, and billing checkout->webhook->plan-upgrade) — see
// production_tasks.md's "Add E2E tests for the two highest-stakes user
// flows" entry and client/e2e/*.spec.js for the full story.
//
// Boots BOTH apps itself (webServer array) so `npx playwright test` is
// self-contained and doesn't depend on `npm run dev` already running:
//   - the server, with AI_PROVIDER=mock (see server/src/ai/provider/mock.js)
//     injected ONLY into this spawned process's env — never set globally in
//     server/.env, so normal `npm run dev` still uses the real openrouter
//     provider. Also points MONGODB_URI at a separate "Study_e2e" database
//     on the same local mongod as dev (or, in CI, at the `mongodb` service
//     container — see ../../.github/workflows/ci.yml) so E2E runs never
//     read/write real dev data.
//   - the client's own Vite dev server (port 5173), which already proxies
//     /api to the server (vite.config.js) — no separate API base URL needed.
const serverDir = path.resolve(import.meta.dirname, "../server");
const mongoUri = process.env.E2E_MONGODB_URI || "mongodb://127.0.0.1:27017/Study_e2e";

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false, // both specs register real users / hit the real (mocked) pipeline — keep it simple and sequential rather than racing shared server state
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node src/index.js",
      cwd: serverDir,
      url: "http://localhost:3000/api/health",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        PORT: "3000",
        AI_PROVIDER: "mock",
        MONGODB_URI: mongoUri,
        CLIENT_URL: "http://localhost:5173",
      },
    },
    {
      command: "npm run dev",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
