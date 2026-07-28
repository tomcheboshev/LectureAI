// E2E: the full upload -> generate -> completed-package flow, the highest-
// stakes flow in the app besides billing (see production_tasks.md's "Add
// E2E tests for the two highest-stakes user flows"). Runs against the real
// UI, the real upload/extraction/validation pipeline, and a real Mongo
// write — the only thing swapped out is the AI model call itself, via
// AI_PROVIDER=mock (server/src/ai/provider/mock.js), injected only into the
// Playwright-launched server process (see playwright.config.js) so this
// stays fast/free/deterministic without touching the real openrouter path
// normal dev/production use.

import { test, expect } from "@playwright/test";
import path from "node:path";

const FIXTURE_PATH = path.resolve(import.meta.dirname, "fixtures/sample-lecture.txt");

function uniqueEmail() {
  return `e2e-upload-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
}

test("register -> upload a lecture file -> generation completes -> package renders real content", async ({ page }) => {
  const email = uniqueEmail();

  // 1. Register a brand-new user through the real UI (never hit the API
  // directly — the point of this test is the real browser-level path).
  // The form's <label>s aren't associated with their <input>s via for/id
  // (RegisterPage.vue), so locate by placeholder text (from src/locales/en.js)
  // instead of getByLabel.
  await page.goto("/register");
  await page.getByPlaceholder("Ada").fill("E2E");
  await page.getByPlaceholder("Lovelace").fill("Tester");
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByPlaceholder("At least 8 characters").fill("TestPass123!");
  await page.getByPlaceholder("Re-enter your password").fill("TestPass123!");
  await page.getByRole("button", { name: "Create account" }).click();

  // RegisterPage swaps to a "done" panel ("You're in") with a link to the
  // dashboard — registration also logs the user in (stores/auth.js's
  // register() sets the access token immediately), so no separate login step
  // is needed.
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({ timeout: 15000 });
  await page.getByRole("link", { name: "Go to dashboard" }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  // 2. Navigate to upload, submit a small real lecture file via the actual
  // file-mode dropzone (exercises the real multer -> extraction path for a
  // .txt source, not just the text-paste mode).
  await page.goto("/upload");
  await page.getByRole("button", { name: "Upload file" }).click();
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(FIXTURE_PATH);
  await expect(page.getByText("sample-lecture.txt")).toBeVisible();

  await page.getByRole("button", { name: "Generate study package" }).click();

  // 3. Wait for the redirect to /package/:id and then for generation to
  // reach status:"completed" — the page already polls (StudyPackagePage.vue,
  // 1.8s interval); this just waits for the DOM state that only appears
  // once polling sees status:"completed", rather than reimplementing
  // polling here. "Mock Chapter 1" is the mock provider's deterministic
  // fixture chapter title (server/src/ai/provider/mock.js).
  await expect(page).toHaveURL(/\/package\/[a-f0-9]+/, { timeout: 15000 });
  await expect(page.getByText("Mock Chapter 1")).toBeVisible({ timeout: 60000 });

  // 4. Assert real content rendered: the chapter title in the Summary tab,
  // and the Quiz tab has real questions.
  await page.getByRole("button", { name: "Quiz", exact: true }).click();
  await expect(page.getByText("Mock quiz question 1?")).toBeVisible();
});
