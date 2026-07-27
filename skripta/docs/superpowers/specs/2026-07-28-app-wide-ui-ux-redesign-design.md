# App-Wide UI/UX Redesign

**Status:** Draft — awaiting user review
**Date:** 2026-07-28
**Scope:** Frontend-only visual/UX redesign of the entire application shell and every top-level page —
design system tokens, shared primitives, Landing, Dashboard, New Package (Upload), Analytics, Settings
(including the avatar-rendering bug), Admin Panel, and a final cross-cutting responsive/consistency pass.
No backend logic changes except the one Vite dev-proxy config line needed to fix the avatar bug (not
backend *code* — a frontend build-tool config file).

This redesign is distinct from and comes after `2026-07-20-premium-learning-ui-design.md`, which covered
only the generated Study Package *reading* experience (`StudyPackagePage.vue`'s content rendering — callouts,
formulas, code examples, etc.). That work is done and out of scope here. This spec covers the *rest* of the
app: the shell around it (nav, dashboard, settings, admin) and the marketing site.

## Goal

Every screen should feel like it belongs to the same premium, modern product — comparable in polish to
Notion, Linear, Stripe Dashboard, Vercel Dashboard, and Duolingo (for the gamified/engagement-adjacent
surfaces). Not a collection of small visual tweaks — a genuine redesign pass per page, built on a
strengthened shared design-token/primitive layer so the consistency isn't hand-maintained per page.

## Non-goals

- No new npm dependencies. Same Vue 3 / Tailwind v4 / Chart.js / `@heroicons/vue` stack — this is about
  using it better, not swapping tools.
- No backend business-logic changes. The avatar bug fix touches `vite.config.js` (a dev-server proxy
  entry) and three `<img>` tags' error-handling — nothing in `server/`.
- No changes to the AI generation pipeline, prompts, or `StudyPackagePage.vue`'s *content* rendering
  (covered by the prior spec) — this pass touches its outer shell (tab nav, header) for consistency only,
  not the callout/formula/code-example system.
- No new marketing copy — sections get restructured/re-spaced, not rewritten.
- No i18n key restructuring beyond what a component swap requires (e.g. new short helper-text strings).

## Current state (confirmed by reading the code before designing this)

- **Tokens**: `client/src/style.css`'s `@theme` block defines `--font-display: "Sora"`, `--font-body:
  "Inter"`, `--font-mono: "JetBrains Mono"`, and `--color-primary/-secondary/-accent/-success/-warning/
  -danger` (indigo/violet/cyan/green/amber/red). Loaded via a single Google Fonts `<link>` in `index.html`.
  No explicit type scale — font sizes are picked ad hoc per page via raw Tailwind utilities. Shadows are
  Tailwind defaults almost everywhere (no custom `--shadow-*` tokens). Border radius is inconsistent
  (`rounded-lg`/`rounded-xl`/`rounded-2xl` mixed without a clear rule).
- **Primitives**: `client/src/components/ui/` has `Modal.vue`, `EmptyState.vue`, `ToastContainer.vue`,
  `CookieConsent.vue`, `InfoCard.vue` (from the prior spec). No shared `StatCard`, no shared status-badge
  component (Settings' Verify/Verified buttons and Admin's status pills are each hand-rolled), no shared
  skeleton-shape primitives beyond one `.skeleton` shimmer utility class each page composes manually.
- **Avatar bug root cause**: `services/auth/avatars.js`'s `saveAvatar()` returns a server-relative path
  (`/uploads/avatars/<uuid>.webp`). `AppShell.vue:42`, `AdminShell.vue:43`, and `SettingsPage.vue:13` all
  render it directly as `<img :src="auth.user.pictureUrl">` with no origin resolution and no `@error`
  handler. `server/src/app.js:109` serves `/uploads` as static files, and `vite.config.js`'s dev-server
  `proxy` block only forwards `/api` (not `/uploads`) to `http://localhost:3000`. In dev, the browser
  requests the image from the Vite dev-server origin, which has nothing at `/uploads/...` → 404 → broken
  image icon. Production (single Express server serving both the built SPA and `/uploads`) isn't affected
  by this specific mismatch, but there's still no `@error` fallback for a genuinely missing/corrupted file.
- **Dashboard**: `DashboardPage.vue` centers content in a constrained max-width column with a 4-card stat
  row (Study Packages, Quiz questions, Flashcards, Subjects) and a storage-used readout, then the package
  grid. No "continue studying," progress, or activity widgets.
- **Analytics**: `AnalyticsPage.vue` already has a 90-day activity heatmap, an activity-trend line chart, and
  an AI-usage-by-kind bar chart (Chart.js) — charts exist and work, but have no explanatory text and
  inconsistent theming from the rest of the app.
- **Admin**: `AdminOverviewPage.vue`/`AdminUsersPage.vue`/etc. use their own ad hoc card/table/badge styling,
  visually disconnected from the main app shell.

## Design

### 1. Design tokens (`client/src/style.css`'s `@theme` block)

- **Typography**: swap the display face from Sora to **Plus Jakarta Sans** (weights 600/700/800); keep
  Inter for body (400/500/600/700, unchanged) and JetBrains Mono for code/data (unchanged). Same Google
  Fonts `<link>` mechanism in `index.html`, just a different family + weight list. Add an explicit type
  scale as CSS custom properties (`--text-xs` through `--text-display-2xl`) so every page pulls from the
  same ramp instead of picking `text-2xl` vs `text-3xl` ad hoc; tighten `letter-spacing` on the two largest
  display sizes (hero headline, page `<h1>`s).
- **Color**: keep the existing indigo/violet/cyan identity (primary `#4f46e5` survives — no rebrand of
  existing marketing screenshots/social previews). Add a proper neutral ramp (`--color-neutral-50`
  through `-900`) with a very slight indigo tint instead of flat Tailwind `slate`, so light/dark surfaces
  read as *chosen* rather than default. `--color-secondary`/`--color-accent` become deliberate semantic
  accents (secondary = premium/highlight moments, accent = informational) rather than interchangeable.
- **Shadows/radius**: add `--shadow-sm/md/lg` (soft, very low-opacity, slightly color-tinted rather than
  pure black) plus a `--shadow-glow` for primary CTAs/active states. Standardize radius to two tiers:
  `--radius-card` (used for every card/input/button) and `--radius-shell` (used for hero blocks, large
  feature panels, modals) — replaces today's ad hoc `rounded-lg`/`xl`/`2xl` mixing.
- **Spacing rhythm**: marketing sections standardize on `py-24` (mobile) / `py-32` (desktop) between major
  sections; app-shell pages standardize on a shared page-header spacing block (title + 1-sentence helper
  text + action row) reused via a small `PageHeader.vue` primitive.

### 2. New/upgraded shared primitives (`client/src/components/ui/`)

- **`StatCard.vue`** — icon, value, label, optional trend delta, built-in skeleton state. Replaces the
  hand-rolled stat blocks in `DashboardPage.vue`, `AnalyticsPage.vue`, and every `Admin*Page.vue`.
- **`StatusBadge.vue`** — dot + label, variants `success`/`warning`/`danger`/`neutral`/`pending`. Replaces
  Settings' bare Verify/Verified buttons and every admin status pill with one consistent component.
- **`Skeleton.vue`** — a couple of composable shapes (line, card, avatar-circle) built on the existing
  `.skeleton` shimmer class, so pages compose a loading state from parts instead of hand-building the
  layout twice (once real, once skeleton).
- **`PageHeader.vue`** — title + optional 1-sentence helper text + optional right-aligned action slot. Used
  by Dashboard/Analytics/Settings/Admin/Upload/StudyPackagePage for the "short helper description"
  requirement, so that copy has one consistent visual treatment instead of being hand-placed per page.
- Buttons/inputs get real `:hover`/`:active`/`:focus-visible`/`:disabled` states defined once in
  `style.css`'s existing `.btn-*`/`.input-field` families (today mostly just a hover background swap).

### 3. Landing Page

- Hero gets an animated mesh-gradient background: 3 large, softly-blurred color blobs (primary/secondary/
  accent at low opacity) drifting slowly via CSS `@keyframes` (transform/translate only — cheap, GPU-
  composited), wrapped in `@media (prefers-reduced-motion: reduce)` to freeze in place, matching the
  existing motion-sensitivity precedent (`useConfetti.js` is opt-in/celebratory, never ambient). Hero copy
  gets a clearer headline/subhead pairing using the new type scale, plus a small trust-badge row (e.g. "No
  credit card required," free-plan callout) above the fold.
- The three existing floating mock cards (quiz/flashcard/learning-path preview) get restyled with the new
  shadow/radius tokens, no structural change.
- Every marketing section (Features, How it works, Benefits, Pricing preview, Testimonials, FAQ, Footer)
  moves to the new spacing rhythm and heading hierarchy — content unchanged, presentation upgraded.

### 4. Dashboard

- Drop the centered/constrained layout for a full-width one with real margins between Sidebar/Navbar and
  content (never edge-to-edge, never artificially narrow).
- Stat row simplifies to **Study Packages only** (drop Storage Used, Quiz questions, Flashcards, Subjects
  — per the brief, these don't carry meaningful daily-use value).
- New widget row (per the approved direction): **Learning Progress** (aggregate completion signal across
  packages — derived from existing data, no new backend field), **Quick Actions** (new package / continue
  last-opened / browse trash), **Daily Motivation** (a small rotating tip/quote, client-side static list,
  no AI call), **Recent Packages** (compact list distinct from the main grid).
- Package cards get real hover elevation (shadow token, slight lift), the new `StatusBadge` for
  generating/failed/ready state, consistent icon sizing, and a cleaner action-button row.

### 5. New Package (Upload) Page

- Clearer step hierarchy (source → details → generate) using `PageHeader.vue` + a visual step indicator.
- Dropzone gets a real drag-active state (border/background shift, not just a hover color change) and a
  determinate upload-progress bar (the API already reports upload progress via axios' `onUploadProgress`,
  already wired per `client/CLAUDE.md` — this is presentation, not new plumbing).
- Generation-progress view reuses `StudyPackagePage.vue`'s existing stage-stepper pattern (queued →
  extracting → generating → saving) restyled with the new tokens, rather than inventing a second pattern.

### 6. Analytics

- Chart.js configs re-themed with the new color tokens (currently hardcoded hex values inline in
  `AnalyticsPage.vue`'s chart-options objects — move to the CSS custom properties where Chart.js's JS
  config allows, otherwise keep hex but match the new palette exactly) and consistent legend styling.
- Every chart gets a `PageHeader`-style one-sentence explanation under its own heading: what it shows, why
  it matters. Short, not a paragraph — e.g. "Your study activity over the last 90 days — darker days mean
  more review sessions."

### 7. Settings

- Every section becomes a consistent card via the shared primitives; Verify/Verified becomes a
  `StatusBadge` (`pending` while unverified with an inline "Resend" action, `success` once verified) instead
  of the current bare button pair.
- **Avatar bug fix**: add an `/uploads` proxy entry to `vite.config.js`'s dev-server `proxy` block,
  mirroring the existing `/api` entry exactly (`target: "http://localhost:3000", changeOrigin: true`) — this
  is the actual root-cause fix for the dev-time 404. Add `@error="pictureLoadFailed = true"` to all three
  `<img :src="pictureUrl">` usages (AppShell/AdminShell/SettingsPage), falling back to the existing initials
  `<span>` when it fires, so a genuinely missing/corrupted file degrades gracefully instead of showing a
  broken-image icon.

### 8. Admin Panel

- Every `Admin*Page.vue` adopts `StatCard`/`StatusBadge`/`PageHeader` and the new spacing/radius/shadow
  tokens — tables, filters, search, and pagination controls restyled to match rather than remaining a
  visually separate "admin skin."

### 9. Cross-cutting passes (done last, across everything touched above)

- Short (1-sentence) helper text under page headings wherever currently missing, via `PageHeader.vue`:
  Analytics, Dashboard, Settings, Admin, Upload, Study Package.
- Responsive QA across mobile/tablet/laptop/desktop breakpoints for every page touched — fix overflow,
  cramped spacing, and any table that needs horizontal scroll wrapping.
- Final consistency pass: hunt for and fix any remaining spacing/typography/hover/transition
  inconsistencies page-to-page.

## Testing / verification approach

No test suite exists for the frontend (confirmed in `client/CLAUDE.md`) — verification is live, in-browser,
per page: load each redesigned page in both light and dark mode, at desktop/tablet/mobile widths, exercise
loading/empty/error states where reachable, and confirm no console errors. The avatar fix gets an explicit
live repro-then-fix check (upload a real image, confirm it renders; the proxy fix specifically needs a dev
server restart to pick up the `vite.config.js` change).

## Execution order (phases)

1. Design system tokens + new shared primitives (`StatCard`, `StatusBadge`, `Skeleton`, `PageHeader`,
   button/input state polish).
2. Landing Page.
3. Dashboard.
4. New Package (Upload) Page.
5. Analytics.
6. Settings + avatar bug fix.
7. Admin Panel.
8. Cross-cutting: helper text pass, responsive QA, final consistency review.

Each phase is independently shippable and reviewable in the browser before moving to the next — later
phases depend on phase 1's tokens/primitives existing, but not on each other.
