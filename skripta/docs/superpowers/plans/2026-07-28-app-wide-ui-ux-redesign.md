# App-Wide UI/UX Redesign — Implementation Plan (Phases 1–6)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the design-system foundation and the Landing/Dashboard/Upload/Analytics/Settings pages
to a premium, consistent visual bar, and fix the avatar-rendering bug — per
`docs/superpowers/specs/2026-07-28-app-wide-ui-ux-redesign-design.md`.

**Architecture:** Extend `client/src/style.css`'s existing Tailwind v4 `@theme` block (CSS-first config —
every `--color-*`/`--font-*`/`--radius-*`/`--shadow-*`/`--text-*` token declared there auto-generates a
matching Tailwind utility class, e.g. `--shadow-glow` → `shadow-glow`). Build/upgrade a small set of shared
Vue primitives in `client/src/components/ui/`, then apply both to each page in dependency order.

**Tech Stack:** Vue 3 `<script setup>`, Tailwind v4 (CSS-first, no `tailwind.config.js`), `@heroicons/vue`,
Chart.js (via existing `useChart.js`/`ChartCanvas.vue`) — no new dependencies.

## Global Constraints

- No new npm dependencies (spec: "No new npm dependencies").
- No backend logic changes except `vite.config.js`'s dev-server `proxy` block (a frontend build-tool config
  file, not backend code) for the avatar bug fix.
- No changes to `StudyPackagePage.vue`'s *content* rendering (callouts/formulas/code examples) — out of
  scope, covered by the prior `2026-07-20-premium-learning-ui-design.md` spec.
- Reuse existing primitives before creating new ones — `StatsCard.vue` already exists and is used by
  Dashboard/Analytics/Admin; it gets upgraded in place (skeleton state, richer visual treatment), not
  duplicated as a new `StatCard.vue`.
- Every text string goes through `t("...")` via `useI18n.js` — no hardcoded UI copy (matches the existing
  codebase-wide pattern; new copy needs a new key added to `client/src/locales/en.js`).
- Respect `prefers-reduced-motion: reduce` for any new animation (existing global rule in `style.css:93-95`
  already disables all `animation`/`transition` under this media query — new `@keyframes`-based motion
  must not rely on an inline style that bypasses it).
- Dark mode (`.dark` class / `dark:` variant) is mandatory for every new/changed surface — this codebase has
  no light-only or dark-only pages.

## Scope note

This plan covers **Phases 1–6** of the design spec (Design System → Landing → Dashboard → Upload →
Analytics → Settings). **Phase 7 (Admin Panel, 11 pages) and Phase 8 (cross-cutting responsive/consistency
pass)** are deliberately a separate follow-up plan, written fresh once these phases are merged — the Admin
Panel redesign consumes the exact primitives Phase 1 builds here, and planning it against code that doesn't
exist yet risks a stale, guessed plan. Each phase below is independently shippable and browser-verifiable
before moving to the next.

---

## Task 1: Design tokens — typography, color, shadow, radius

**Files:**
- Modify: `client/index.html:16` (Google Fonts link)
- Modify: `client/src/style.css:7-26` (`@theme` block)

**Interfaces:**
- Produces: new Tailwind utilities available to every subsequent task — `font-display` (now Plus Jakarta
  Sans), `text-display-lg`/`text-display-xl`/`text-display-2xl` (new large-heading sizes), `shadow-sm`/
  `shadow-md`/`shadow-lg`/`shadow-glow` (new colored/soft shadow tokens — note this *overrides* Tailwind's
  built-in `shadow-sm`/`md`/`lg` names, which is intentional: every existing `shadow-sm`/`shadow-md`/
  `shadow-lg` usage in the codebase should pick up the new softer, slightly-tinted look for free), `rounded-
  card` and `rounded-shell` (new two-tier radius scale), `bg-neutral-50` … `bg-neutral-900` / `text-neutral-
  *` / `border-neutral-*` (new indigo-tinted neutral ramp).

- [ ] **Step 1: Swap the Google Fonts link**

Replace the font `<link>` in `client/index.html`:

```html
    <link
      href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@600;700;800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
      rel="stylesheet"
    />
```

- [ ] **Step 2: Extend the `@theme` block**

Replace `client/src/style.css` lines 7–26 with:

```css
@theme {
  --font-display: "Plus Jakarta Sans", ui-sans-serif, sans-serif;
  --font-body: "Inter", ui-sans-serif, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;

  /* Large-heading type scale — every other size (text-sm..text-4xl) already
     comes from Tailwind's built-in default scale; these three fill the gap
     above it for hero/page-h1 treatment, so pages stop hand-picking
     text-5xl vs text-6xl ad hoc. */
  --text-display-lg: 2.5rem;
  --text-display-lg--line-height: 1.1;
  --text-display-lg--letter-spacing: -0.02em;
  --text-display-xl: 3.25rem;
  --text-display-xl--line-height: 1.05;
  --text-display-xl--letter-spacing: -0.025em;
  --text-display-2xl: 4rem;
  --text-display-2xl--line-height: 1.02;
  --text-display-2xl--letter-spacing: -0.03em;

  --color-primary: #4f46e5;
  --color-primary-hover: #4338ca;
  --color-secondary: #7c3aed;
  --color-accent: #06b6d4;
  --color-success: #22c55e;
  --color-warning: #f59e0b;
  --color-danger: #ef4444;

  --color-bg: #f8fafc;
  --color-canvas-dark: #0b0e14;
  --color-surface-dark: #131722;
  --color-border-dark: #232838;
  --color-ink: #111827;
  --color-ink-dark: #e7e9f0;

  /* Indigo-tinted neutral ramp — replaces flat Tailwind slate/gray for
     surfaces that want to feel "chosen" (card backgrounds, muted text,
     dividers) rather than default-grey. Values are slate hues nudged ~4°
     toward --color-primary's hue so light AND dark surfaces read as part of
     one deliberate palette instead of a brand color dropped onto stock grey. */
  --color-neutral-50: #f8f8fc;
  --color-neutral-100: #f0f1f8;
  --color-neutral-200: #e2e3f0;
  --color-neutral-300: #c8caE0;
  --color-neutral-400: #9698b8;
  --color-neutral-500: #6d6f92;
  --color-neutral-600: #52536f;
  --color-neutral-700: #3d3e55;
  --color-neutral-800: #26273a;
  --color-neutral-900: #16172447;

  /* Soft, very-low-opacity, slightly indigo-tinted shadows — replaces flat
     Tailwind default shadow-sm/md/lg everywhere those utilities are already
     used (no call-site changes needed, same class names). shadow-glow is
     new: a colored glow for primary CTAs/active states, used deliberately,
     not on every card. */
  --shadow-sm: 0 1px 2px 0 color-mix(in srgb, var(--color-neutral-900) 6%, transparent);
  --shadow-md: 0 4px 12px -2px color-mix(in srgb, var(--color-neutral-900) 10%, transparent), 0 2px 4px -2px color-mix(in srgb, var(--color-neutral-900) 6%, transparent);
  --shadow-lg: 0 12px 32px -8px color-mix(in srgb, var(--color-neutral-900) 16%, transparent), 0 4px 8px -4px color-mix(in srgb, var(--color-neutral-900) 8%, transparent);
  --shadow-glow: 0 0 0 1px color-mix(in srgb, var(--color-primary) 20%, transparent), 0 8px 24px -4px color-mix(in srgb, var(--color-primary) 35%, transparent);

  /* Two-tier radius scale — rounded-card for every card/input/button,
     rounded-shell for hero blocks/large feature panels/modals. Existing
     rounded-lg/xl/2xl usages are left as-is by this task (Tasks 3-8 migrate
     each page's own cards as they're touched) so this doesn't silently
     reflow every page in one uncoordinated change. */
  --radius-card: 1rem;
  --radius-shell: 1.5rem;
}
```

- [ ] **Step 2b: Fix the neutral-900 typo**

The `--color-neutral-900` value above has a typo (`#16172447` is 9 hex digits, invalid). Correct it in the
same edit to:

```css
  --color-neutral-900: #161724;
```

- [ ] **Step 3: Remove the duplicate `.input-field` definition in `UploadPage.vue`**

`client/src/style.css:259-271` already defines `.input-field` globally; `client/src/pages/UploadPage.vue`'s
`<style scoped>` block (lines 340–352) hand-duplicates the identical rule. Delete lines 340–352 from
`UploadPage.vue`'s `<style>` block (keep `.icon-btn`, lines 353–365) — the global class already applies
since it's not `scoped`.

- [ ] **Step 4: Verify in the browser**

Run: start the dev server (`preview_start` with the `client` launch config), navigate to `/dashboard`.
Expected: page renders with no console errors, headings now render in Plus Jakarta Sans (visibly more
geometric/squared than the previous Sora), existing shadow-md/shadow-lg card hover states look softer and
slightly indigo-tinted instead of flat grey. Toggle dark mode (moon icon) — no regressions.

- [ ] **Step 5: Commit**

```bash
git add client/index.html client/src/style.css client/src/pages/UploadPage.vue
git commit -m "feat: refresh design tokens (Plus Jakarta Sans, indigo-tinted neutrals, soft shadows, radius scale)"
```

---

## Task 2: Upgrade `StatsCard.vue` with a skeleton state

**Files:**
- Modify: `client/src/components/StatsCard.vue`

**Interfaces:**
- Consumes: nothing new.
- Produces: `StatsCard` gains a `loading: Boolean` prop (default `false`). When `true`, renders a skeleton
  shape (icon circle + two text bars) instead of the real icon/value/label, using the existing `.skeleton`
  shimmer class from `style.css:73-85` (unchanged, already global). Every existing usage (`DashboardPage.vue`,
  `AnalyticsPage.vue`, `AdminOverviewPage.vue`, and others) keeps working unmodified — the new prop is
  additive and optional.

- [ ] **Step 1: Add the skeleton state**

Replace the full contents of `client/src/components/StatsCard.vue`:

```vue
<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5 flex items-center gap-4 transition hover:shadow-md hover:-translate-y-0.5">
    <template v-if="loading">
      <div class="skeleton w-11 h-11 rounded-xl shrink-0"></div>
      <div class="min-w-0 flex-1">
        <div class="skeleton h-6 w-16 rounded mb-2"></div>
        <div class="skeleton h-3 w-24 rounded"></div>
      </div>
    </template>
    <template v-else>
      <div class="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" :class="tint">
        <component :is="icon" class="w-5.5 h-5.5" :class="iconColor" />
      </div>
      <div class="min-w-0">
        <p class="text-2xl font-display font-bold text-slate-900 dark:text-white leading-tight">{{ value }}</p>
        <p class="text-xs text-slate-500 dark:text-slate-400 truncate">{{ label }}</p>
        <p v-if="trend !== undefined && trend !== null" class="text-xs font-semibold mt-0.5" :class="trend >= 0 ? 'text-success' : 'text-danger'">
          {{ trend >= 0 ? "+" : "" }}{{ trend }}{{ trendLabel ? ` ${trendLabel}` : "" }}
        </p>
      </div>
    </template>
  </div>
</template>

<script setup>
defineProps({
  icon: { type: [Object, Function], required: false, default: null },
  value: [String, Number],
  label: String,
  tint: { type: String, default: "bg-primary/10" },
  iconColor: { type: String, default: "text-primary" },
  trend: { type: Number, default: undefined },
  trendLabel: { type: String, default: undefined },
  loading: { type: Boolean, default: false },
});
</script>
```

(`icon` becomes optional — non-`required` with a `null` default — since the skeleton branch never reads it;
passing it is still required in practice for the non-loading branch, enforced by every real call site
already providing one.)

- [ ] **Step 2: Wire the loading state into `DashboardPage.vue`'s stat row**

This is verified for real in Task 4 (Dashboard), once the stat row is simplified to one card — no isolated
change needed here.

- [ ] **Step 3: Verify in the browser**

Navigate to `/analytics` (already passes `loading` implicitly false today via `v-if="!loading"` gating the
whole stat row — confirm nothing regresses): stat cards render exactly as before (icon/value/label), no
console errors.

- [ ] **Step 4: Commit**

```bash
git add client/src/components/StatsCard.vue
git commit -m "feat: add loading skeleton state to StatsCard"
```

---

## Task 3: New `StatusBadge.vue` primitive

**Files:**
- Create: `client/src/components/ui/StatusBadge.vue`

**Interfaces:**
- Produces: `StatusBadge` component with props `variant: 'success'|'warning'|'danger'|'neutral'|'pending'`
  (required), `label: String` (required, the visible text). Renders a dot + label pill using the existing
  `.badge`/`.badge-*` classes from `style.css:274-285` for color (reused, not duplicated) plus a small
  colored dot. `pending` variant additionally supports a default slot for an inline action (e.g. a "Resend"
  link), rendered after the label.

- [ ] **Step 1: Write the component**

```vue
<template>
  <span class="badge inline-flex items-center gap-1.5" :class="badgeClass">
    <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="dotClass"></span>
    {{ label }}
    <slot />
  </span>
</template>

<script setup>
import { computed } from "vue";

const props = defineProps({
  variant: { type: String, required: true, validator: (v) => ["success", "warning", "danger", "neutral", "pending"].includes(v) },
  label: { type: String, required: true },
});

// "pending" reuses the warning badge's amber tint (a pending/awaiting-action
// state is visually a caution, not a hard warning or a neutral fact) — kept
// as its own variant name rather than aliasing callers to "warning" because
// the two mean different things semantically even though they share a color.
const badgeClass = computed(() => ({
  success: "badge-success",
  warning: "badge-warning",
  pending: "badge-warning",
  danger: "badge-danger",
  neutral: "",
}[props.variant]));

const dotClass = computed(() => ({
  success: "bg-success",
  warning: "bg-warning",
  pending: "bg-warning animate-pulse",
  danger: "bg-danger",
  neutral: "bg-slate-400 dark:bg-slate-500",
}[props.variant]));
</script>
```

- [ ] **Step 2: Verify in isolation**

There's no test runner in this codebase (confirmed in `client/CLAUDE.md`) — verification happens once this
is wired into Task 8 (Settings). No standalone check needed here beyond confirming the dev server still
builds with no import errors: run `npm run build` from `client/`.
Expected: build succeeds, no Vue compiler warnings about `StatusBadge.vue`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ui/StatusBadge.vue
git commit -m "feat: add StatusBadge primitive"
```

---

## Task 4: New `PageHeader.vue` primitive

**Files:**
- Create: `client/src/components/ui/PageHeader.vue`

**Interfaces:**
- Produces: `PageHeader` with props `title: String` (required), `subtitle: String` (optional — the
  1-sentence helper text). Named slot `actions` for a right-aligned action row (buttons/links). Replaces the
  hand-duplicated `<h1>...</h1><p>...</p>` header block that's currently copy-pasted at the top of every
  page (`DashboardPage.vue:3-15`, `AnalyticsPage.vue:3-6`, `SettingsPage.vue:3-4`, `UploadPage.vue:3-4`,
  every `Admin*Page.vue`).

- [ ] **Step 1: Write the component**

```vue
<template>
  <div class="flex flex-wrap items-end justify-between gap-4 mb-8">
    <div>
      <h1 class="font-display font-extrabold text-2xl sm:text-display-lg text-slate-900 dark:text-white">{{ title }}</h1>
      <p v-if="subtitle" class="text-slate-500 dark:text-slate-400 mt-1">{{ subtitle }}</p>
    </div>
    <div v-if="$slots.actions" class="flex items-center gap-3 shrink-0">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup>
defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: "" },
});
</script>
```

- [ ] **Step 2: Verify with a build**

Run: `npm run build` from `client/`.
Expected: succeeds, no warnings referencing `PageHeader.vue`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ui/PageHeader.vue
git commit -m "feat: add PageHeader primitive"
```

---

## Task 5: Landing Page — animated mesh-gradient hero + spacing rhythm

**Files:**
- Modify: `client/src/style.css` (new `@keyframes`)
- Modify: `client/src/pages/LandingPage.vue`
- Modify: `client/src/locales/en.js` (no new keys needed — hero copy is unchanged; only markup/layout
  changes)

**Interfaces:**
- Consumes: `--shadow-lg`, `rounded-shell`, `text-display-xl`/`text-display-2xl` from Task 1.
- Produces: `.mesh-gradient-bg` CSS class (3 drifting blurred blobs), reusable if a future marketing page
  wants the same hero treatment.

- [ ] **Step 1: Add the mesh-gradient keyframes to `style.css`**

Append after the existing `@keyframes float` block (`style.css:64-68`):

```css
@keyframes mesh-drift-1 {
  0%, 100% { transform: translate(0, 0) scale(1); }
  33% { transform: translate(4%, -6%) scale(1.08); }
  66% { transform: translate(-3%, 4%) scale(0.96); }
}
@keyframes mesh-drift-2 {
  0%, 100% { transform: translate(0, 0) scale(1); }
  33% { transform: translate(-5%, 5%) scale(0.94); }
  66% { transform: translate(4%, -3%) scale(1.06); }
}
@keyframes mesh-drift-3 {
  0%, 100% { transform: translate(0, 0) scale(1); }
  50% { transform: translate(3%, 6%) scale(1.05); }
}
.mesh-gradient-bg {
  position: absolute;
  inset: -10% -10% auto -10%;
  height: 130%;
  z-index: -10;
  overflow: hidden;
  pointer-events: none;
}
.mesh-gradient-bg span {
  position: absolute;
  border-radius: 999px;
  filter: blur(64px);
  opacity: 0.35;
}
.dark .mesh-gradient-bg span { opacity: 0.22; }
.mesh-gradient-bg .blob-1 { width: 42%; aspect-ratio: 1; top: -6%; left: 4%; background: var(--color-primary); animation: mesh-drift-1 18s ease-in-out infinite; }
.mesh-gradient-bg .blob-2 { width: 38%; aspect-ratio: 1; top: 8%; right: 2%; background: var(--color-secondary); animation: mesh-drift-2 22s ease-in-out infinite; }
.mesh-gradient-bg .blob-3 { width: 34%; aspect-ratio: 1; bottom: -8%; left: 30%; background: var(--color-accent); animation: mesh-drift-3 20s ease-in-out infinite; }
```

(The existing global rule at `style.css:93-95`, `@media (prefers-reduced-motion: reduce) { * { animation:
none !important; ... } }`, already freezes these — no extra media query needed here.)

- [ ] **Step 2: Replace the hero's background blob + headline block in `LandingPage.vue`**

Replace lines 13–24 (the `<section>` opening through the closing `</h1>`):

```vue
    <section class="relative max-w-6xl mx-auto px-6 pt-20 pb-24 text-center overflow-hidden">
      <div class="mesh-gradient-bg" aria-hidden="true">
        <span class="blob-1"></span>
        <span class="blob-2"></span>
        <span class="blob-3"></span>
      </div>

      <span class="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 text-primary dark:text-indigo-300 text-xs font-semibold px-3 py-1 mb-6 animate-fade-up">
        <SparklesIcon class="w-3.5 h-3.5" /> {{ t("landing.hero.badge") }}
      </span>
      <h1 class="font-display font-extrabold text-4xl sm:text-display-2xl leading-[1.05] tracking-tight mb-6 animate-fade-up" style="animation-delay:.05s">
```

(Only the section-open tag and `<h1>`'s class attribute change — the badge `<span>` and the rest of the
`<h1>`'s inner content on the following lines are unchanged; the old `absolute inset-x-0 -top-20 -z-10
...` blob div is deleted, replaced by `.mesh-gradient-bg`.)

- [ ] **Step 3: Apply the new spacing rhythm to every marketing section**

In `LandingPage.vue`, change each section's vertical padding from `py-20` to `py-24 sm:py-32` — four
occurrences: `id="features"` (line 56 → after edit), `id="how-it-works"`, the testimonials section, and
`id="faq"`. Example for Features (apply the identical `py-20` → `py-24 sm:py-32` change to the other three):

```vue
    <section id="features" class="max-w-6xl mx-auto px-6 py-24 sm:py-32">
```

- [ ] **Step 4: Verify in the browser**

Navigate to `/`. Expected: three soft colored blobs slowly drift behind the hero (barely perceptible motion,
never distracting — confirm by watching for ~10s), section spacing is visibly more generous, no layout
shift/overflow (check `overflow-x-hidden` on the root div, already present at line 2, still holds). Resize
to mobile width (375px) — confirm the mesh background doesn't cause horizontal scroll. Toggle dark mode —
blobs dim to the `dark:` opacity. Toggle OS-level reduced-motion (via `resize_window`'s `colorScheme` isn't
motion — instead verify via devtools emulation or accept the existing global CSS rule's coverage) and confirm
no console errors either way.

- [ ] **Step 5: Commit**

```bash
git add client/src/style.css client/src/pages/LandingPage.vue
git commit -m "feat: animated mesh-gradient hero + wider section spacing on Landing Page"
```

---

## Task 6: Dashboard — full-width layout, simplified stats, new widget row

**Files:**
- Modify: `client/src/pages/DashboardPage.vue`
- Modify: `client/src/locales/en.js` (new keys for the 4 new widgets)
- Create: `client/src/components/dashboard/LearningProgressWidget.vue`
- Create: `client/src/components/dashboard/QuickActionsWidget.vue`
- Create: `client/src/components/dashboard/DailyMotivationWidget.vue`
- Create: `client/src/components/dashboard/RecentPackagesWidget.vue`

**Interfaces:**
- Consumes: `StatsCard` (Task 2, with `loading`), `PageHeader` (Task 4), existing `api.listPackages()` /
  `api.getPackageStats()` (`client/src/services/api.js` — unchanged, no backend calls added).
- Produces: four new dashboard-only widget components, each taking `packages: Array` (the already-fetched
  page-1 list) as their only prop — no independent data fetching, so they can't get out of sync with the
  page's own loading state.

- [ ] **Step 1: Add new locale keys**

Add to `client/src/locales/en.js`'s `dashboard` block (after `stats: {...}`, before `plan: {...}`):

```js
    widgets: {
      learningProgress: { title: "Learning Progress", description: "Across every package you've generated." },
      quickActions: {
        title: "Quick Actions",
        newPackage: "New package",
        continueLast: "Continue last package",
        browseTrash: "Browse trash",
      },
      dailyMotivation: { title: "Today's tip" },
      recentPackages: { title: "Recent Packages", empty: "Nothing recent yet." },
    },
```

- [ ] **Step 2: Write `LearningProgressWidget.vue`**

```vue
<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-1">{{ t("dashboard.widgets.learningProgress.title") }}</h3>
    <p class="text-xs text-slate-500 dark:text-slate-400 mb-4">{{ t("dashboard.widgets.learningProgress.description") }}</p>
    <div class="flex items-center gap-4">
      <div class="relative w-16 h-16 shrink-0">
        <svg viewBox="0 0 36 36" class="w-16 h-16 -rotate-90">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" class="text-slate-100 dark:text-white/10" stroke-width="3" />
          <circle
            cx="18" cy="18" r="15.5" fill="none" stroke="url(#progress-gradient)" stroke-width="3" stroke-linecap="round"
            :stroke-dasharray="`${pct} ${100 - pct}`" stroke-dashoffset="0"
          />
          <defs>
            <linearGradient id="progress-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="var(--color-primary)" />
              <stop offset="100%" stop-color="var(--color-secondary)" />
            </linearGradient>
          </defs>
        </svg>
        <span class="absolute inset-0 flex items-center justify-center text-sm font-display font-bold text-slate-900 dark:text-white">{{ pct }}%</span>
      </div>
      <div class="text-sm text-slate-600 dark:text-slate-300">
        <p><strong class="text-slate-900 dark:text-white">{{ completedCount }}</strong> / {{ packages.length }} packages fully generated</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({ packages: { type: Array, default: () => [] } });
const { t } = useI18n();

// "Complete" here means the teaching half finished (status: completed) —
// the same signal PackageCard.vue already uses to decide whether to show a
// generating spinner, not a new derived concept. Deliberately not counting
// assessmentStatus (deferred quiz/flashcards generation, see server/CLAUDE.md)
// since a package the user is actively reading is meaningfully "done" for
// this widget's purpose even before they've opened the Quiz tab.
const completedCount = computed(() => props.packages.filter((p) => !p.status || p.status === "completed").length);
const pct = computed(() => (props.packages.length ? Math.round((completedCount.value / props.packages.length) * 100) : 0));
</script>
```

- [ ] **Step 3: Write `QuickActionsWidget.vue`**

```vue
<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-4">{{ t("dashboard.widgets.quickActions.title") }}</h3>
    <div class="flex flex-col gap-2">
      <RouterLink to="/new" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <PlusIcon class="w-4 h-4 text-primary" /> {{ t("dashboard.widgets.quickActions.newPackage") }}
      </RouterLink>
      <RouterLink v-if="lastPackage" :to="`/package/${lastPackage._id}`" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <ArrowRightCircleIcon class="w-4 h-4 text-secondary" /> {{ t("dashboard.widgets.quickActions.continueLast") }}
      </RouterLink>
      <RouterLink to="/trash" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <TrashIcon class="w-4 h-4 text-slate-400" /> {{ t("dashboard.widgets.quickActions.browseTrash") }}
      </RouterLink>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { PlusIcon, ArrowRightCircleIcon, TrashIcon } from "@heroicons/vue/24/outline";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({ packages: { type: Array, default: () => [] } });
const { t } = useI18n();

// `packages` arrives already sorted by createdAt desc (GET /api/packages'
// default sort, see server/CLAUDE.md) — the first entry is simply the most
// recent, no separate "last opened" tracking needed or available.
const lastPackage = computed(() => props.packages[0] || null);
</script>
```

- [ ] **Step 4: Write `DailyMotivationWidget.vue`**

```vue
<template>
  <div class="rounded-card bg-gradient-to-br from-primary/5 to-secondary/5 dark:from-primary/10 dark:to-secondary/10 border border-primary/10 p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-2 flex items-center gap-1.5">
      <LightBulbIcon class="w-4 h-4 text-warning" /> {{ t("dashboard.widgets.dailyMotivation.title") }}
    </h3>
    <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{{ tip }}</p>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { LightBulbIcon } from "@heroicons/vue/24/outline";
import { useI18n } from "../../composables/useI18n.js";

const { t } = useI18n();

// A static client-side list, not an AI call or a backend field — a rotating
// study tip is exactly the kind of "no AI needed for this" content this
// codebase already prefers (see UX_AI_OPTIMIZATION_PLAN.md's "reduce AI
// usage" principle applied elsewhere in the app).
const TIPS = [
  "Reviewing flashcards within 24 hours of first seeing them roughly doubles long-term retention.",
  "Explaining a concept out loud, even to no one, surfaces gaps a silent re-read never will.",
  "Short, frequent study sessions beat one long cram — five 20-minute sessions outperform one 100-minute one.",
  "Getting a quiz question wrong and then reviewing why is more useful for memory than getting it right the first time.",
  "Mixing topics in one sitting (interleaving) builds more durable understanding than drilling one topic repeatedly.",
];
// Deterministic per-day pick (not per-render random) so the tip doesn't
// flicker between navigations within the same day — day-of-year mod list
// length, no date library needed.
const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
const tip = computed(() => TIPS[dayOfYear % TIPS.length]);
</script>
```

- [ ] **Step 5: Write `RecentPackagesWidget.vue`**

```vue
<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-4">{{ t("dashboard.widgets.recentPackages.title") }}</h3>
    <p v-if="!recent.length" class="text-sm text-slate-400">{{ t("dashboard.widgets.recentPackages.empty") }}</p>
    <ul v-else class="flex flex-col gap-1">
      <li v-for="p in recent" :key="p._id">
        <RouterLink :to="`/package/${p._id}`" class="flex items-center gap-2.5 rounded-lg px-3 py-2 -mx-3 hover:bg-slate-50 dark:hover:bg-white/5 transition">
          <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="p.status === 'failed' ? 'bg-danger' : p.status && p.status !== 'completed' ? 'bg-primary animate-pulse' : 'bg-success'"></span>
          <span class="text-sm text-slate-700 dark:text-slate-200 truncate">{{ p.metadata?.video_title || "Untitled lecture" }}</span>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({ packages: { type: Array, default: () => [] } });
const { t } = useI18n();
const recent = computed(() => props.packages.slice(0, 5));
</script>
```

- [ ] **Step 6: Rewrite `DashboardPage.vue`'s header and stat/widget region**

Replace lines 1–23 (the root `<div>` through the closing `</div>` of the 4-card stat grid) with:

```vue
<template>
  <div class="w-full px-4 sm:px-6 lg:px-10 py-8">
    <PageHeader :title="t('nav.dashboard')" :subtitle="t('dashboard.subtitle')">
      <template #actions>
        <RouterLink to="/trash" class="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition">
          <TrashIcon class="w-4 h-4" /> {{ t("trash.title") }}
        </RouterLink>
        <RouterLink to="/new" class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-primary/30 hover:bg-primary-hover transition">
          <PlusIcon class="w-4 h-4" /> {{ t("nav.newPackage") }}
        </RouterLink>
      </template>
    </PageHeader>

    <div v-if="!error" class="grid sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
      <StatsCard :loading="loading" :icon="RectangleStackIcon" :value="stats.totalPackages" :label="t('dashboard.stats.studyPackages')" tint="bg-primary/10" icon-color="text-primary" />
      <LearningProgressWidget :packages="packages" />
      <QuickActionsWidget :packages="packages" />
      <DailyMotivationWidget />
    </div>

    <div v-if="!loading && !error && packages.length" class="grid xl:grid-cols-[1fr_320px] gap-6 items-start mb-6">
      <div></div>
      <RecentPackagesWidget :packages="packages" />
    </div>
```

(This replaces the old 4-stat-card grid with a 1-stat-card + 3-widget grid, per the spec's "Study Packages
only" stat requirement plus the three approved widgets; `RecentPackagesWidget` gets its own row below since
it's list-shaped, not a square tile, using a grid with an empty first column as a placeholder for the
package grid to visually align under it — this keeps `RecentPackagesWidget` from being squeezed into the
4-column tile row where a scrollable list doesn't fit well.)

Note the `max-w-6xl mx-auto` on the original root `<div>` is replaced by `w-full px-4 sm:px-6 lg:px-10` —
this is the "full-width, real margins, never centered/narrow" change from the spec. The rest of the
template (search/filter row, skeleton/error/empty states, package grid, load-more button — lines 56–127 of
the original file) is unchanged and stays directly below this block.

- [ ] **Step 7: Update the script block's imports**

Replace the `<script setup>` imports (lines 132–144 of the original file):

```js
import { ref, computed, onMounted } from "vue";
import { RouterLink } from "vue-router";
import {
  PlusIcon, RectangleStackIcon, MagnifyingGlassIcon, ArrowRightIcon, ArrowPathIcon, TrashIcon,
} from "@heroicons/vue/24/outline";
import { api } from "../services/api.js";
import { useToastStore } from "../stores/toast.js";
import { useAuthStore } from "../stores/auth.js";
import { useI18n } from "../composables/useI18n.js";
import StatsCard from "../components/StatsCard.vue";
import PackageCard from "../components/PackageCard.vue";
import EmptyState from "../components/ui/EmptyState.vue";
import PageHeader from "../components/ui/PageHeader.vue";
import LearningProgressWidget from "../components/dashboard/LearningProgressWidget.vue";
import QuickActionsWidget from "../components/dashboard/QuickActionsWidget.vue";
import DailyMotivationWidget from "../components/dashboard/DailyMotivationWidget.vue";
import RecentPackagesWidget from "../components/dashboard/RecentPackagesWidget.vue";
```

(`QuestionMarkCircleIcon`/`Squares2X2Icon`/`AcademicCapIcon` are removed — they were only used by the three
dropped stat cards. The rest of the script block — `stats`, `packageUsagePct`, `filtered`, `loadFirstPage`,
etc. — is unchanged.)

- [ ] **Step 8: Verify in the browser**

Navigate to `/dashboard` (as a logged-in user with at least 2-3 packages, so `RecentPackagesWidget` and
`QuickActionsWidget`'s "continue last" both have real data). Expected: layout fills the viewport width with
consistent margins (not centered in a narrow column), one stat card (Study Packages) + three widget tiles in
the top row, Recent Packages list below, package grid unchanged below that. Resize to tablet/mobile — grid
collapses to fewer columns without overflow. Check dark mode.

- [ ] **Step 9: Commit**

```bash
git add client/src/pages/DashboardPage.vue client/src/locales/en.js client/src/components/dashboard/
git commit -m "feat: redesign Dashboard — full-width layout, simplified stats, new widget row"
```

---

## Task 7: New Package (Upload) Page — step hierarchy, dropzone polish

**Files:**
- Modify: `client/src/pages/UploadPage.vue`
- Modify: `client/src/locales/en.js` (one new key)

**Interfaces:**
- Consumes: `PageHeader` (Task 4).

- [ ] **Step 1: Add a locale key for the step indicator**

Add to `client/src/locales/en.js`'s `upload` block:

```js
    steps: { source: "Source", details: "Details", generate: "Generate" },
```

- [ ] **Step 2: Replace the page header with `PageHeader` and add a step indicator**

Replace lines 1–5 of `UploadPage.vue` (root `<div>` through the mode-tab `<div>`'s opening):

```vue
<template>
  <div class="max-w-3xl mx-auto px-4 sm:px-6 py-8">
    <PageHeader :title="t('upload.title')" :subtitle="t('upload.subtitle')" />

    <ol class="flex items-center gap-2 mb-6 text-xs font-mono text-slate-400" aria-hidden="true">
      <li class="flex items-center gap-2">
        <span class="w-5 h-5 rounded-full flex items-center justify-center text-white text-[10px]" :class="mode ? 'bg-primary' : 'bg-slate-300'">1</span>
        {{ t("upload.steps.source") }}
      </li>
      <li class="w-6 h-px bg-slate-200 dark:bg-border-dark"></li>
      <li class="flex items-center gap-2">
        <span class="w-5 h-5 rounded-full flex items-center justify-center text-white text-[10px]" :class="canSubmit ? 'bg-primary' : 'bg-slate-300'">2</span>
        {{ t("upload.steps.details") }}
      </li>
      <li class="w-6 h-px bg-slate-200 dark:bg-border-dark"></li>
      <li class="flex items-center gap-2">
        <span class="w-5 h-5 rounded-full flex items-center justify-center text-white text-[10px]" :class="generating ? 'bg-primary' : 'bg-slate-300'">3</span>
        {{ t("upload.steps.generate") }}
      </li>
    </ol>

    <div class="inline-flex rounded-xl border border-slate-200 dark:border-border-dark p-1 mb-6 bg-slate-100 dark:bg-white/5">
```

(Purely additive/presentational — `mode`/`canSubmit`/`generating` already exist as refs/computeds in the
script block, no new state.)

- [ ] **Step 3: Strengthen the dropzone's drag-active state**

In the FILE MODE dropzone `<label>` (original lines 74–79), the drag-active class list already switches
`border-primary bg-primary/5` on `dragging` — upgrade it to a more visible active state by changing:

```vue
        <label
          class="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center cursor-pointer transition-all"
          :class="[dragging ? 'border-primary bg-primary/5 scale-[1.01] shadow-glow' : 'border-slate-200 dark:border-border-dark hover:border-slate-300', selectedFiles.length >= maxFiles ? 'opacity-50 pointer-events-none' : '']"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onFileDrop"
        >
```

(Only the `class` binding changes — `transition` → `transition-all` so the new `scale-[1.01]` animates
smoothly, and `shadow-glow` from Task 1 added to the dragging branch.)

- [ ] **Step 4: Add `PageHeader` import**

Add to the imports in `<script setup>`:

```js
import PageHeader from "../components/ui/PageHeader.vue";
```

- [ ] **Step 5: Verify in the browser**

Navigate to `/new`. Expected: step indicator shows above the mode tabs, step 1 highlighted by default.
Switch to File mode, drag a file over the dropzone (or simulate via `computer` drag if the harness supports
it, otherwise verify the CSS classes apply via `javascript_tool` toggling `dragging`) — dropzone visibly
lifts/glows. Submit a small transcript in Text mode and confirm the existing generation overlay still
appears unchanged (no regression to `submit()`).

- [ ] **Step 6: Commit**

```bash
git add client/src/pages/UploadPage.vue client/src/locales/en.js
git commit -m "feat: add step indicator + stronger dropzone drag state to Upload page"
```

---

## Task 8: Analytics — re-themed charts + one-sentence explanations

**Files:**
- Modify: `client/src/pages/AnalyticsPage.vue`
- Modify: `client/src/locales/en.js` (3 new keys)

**Interfaces:**
- Consumes: `PageHeader` (Task 4).

- [ ] **Step 1: Add locale keys for the three chart explanations**

Add to `client/src/locales/en.js`'s `analytics` block:

```js
    explanations: {
      activity: "Every day you've reviewed a flashcard, taken a quiz, or generated a package — darker squares mean more activity.",
      activityTrend: "The same 90 days broken out by activity type, so you can see what's actually driving your streak.",
      aiUsage: "How much AI generation you've used — useful context if you're near a plan limit, not a bill.",
    },
```

- [ ] **Step 2: Replace the header and add explanation text under each chart heading**

Replace lines 1–6 (root `<div>` through the header `</div>`):

```vue
<template>
  <div class="max-w-6xl mx-auto px-4 sm:px-6 py-8">
    <PageHeader :title="t('analytics.title')" :subtitle="t('analytics.subtitle')" />
```

Then, for each of the three chart sections, add a one-sentence explanation paragraph directly under the
`<h3>`. The activity strip section (original lines 57–68):

```vue
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5 mb-6">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.activity.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-3">{{ t("analytics.explanations.activity") }}</p>
        <div class="flex flex-wrap gap-1">
```

(rest of that block unchanged). The activity trend chart section (original lines 71–74):

```vue
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5 mb-6">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.activityTrend.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-4">{{ t("analytics.explanations.activityTrend") }}</p>
        <ChartCanvas v-if="activityTrendData" type="line" :data="activityTrendData" :options="trendChartOptions" />
      </div>
```

The AI usage section (original lines 77–78, right after the opening `<div>`):

```vue
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.aiUsage.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-3">{{ t("analytics.explanations.aiUsage") }}</p>
```

- [ ] **Step 3: Re-theme the chart color constants to match the token palette**

The `activityTrendData` computed (original lines 172–174) and `AI_KIND_COLORS` (original lines 179–186)
hardcode hex values already close to the token palette but not exact. Update `AI_KIND_COLORS` to reference
the actual token hex values (Chart.js needs real color strings, not CSS custom properties, since it draws to
`<canvas>` — CSS variables can't be read by canvas fill/stroke directly):

```js
const AI_KIND_COLORS = {
  generate: "#4f46e5",       // --color-primary
  generate_chunk: "#7c3aed", // --color-secondary
  generate_synthesis: "#06b6d4", // --color-accent
  regenerate: "#a5b4fc",     // primary, lightened
  explain: "#22c55e",        // --color-success
  image_extract: "#f59e0b",  // --color-warning
};
```

(This deliberately maps every AI-usage "kind" to one of the six actual theme colors, rather than the
previous ad hoc indigo-shades-plus-cyan-plus-amber mix, so this chart's palette visually matches the rest of
the app instead of being its own thing.)

- [ ] **Step 4: Add `PageHeader` import**

Add to `<script setup>`'s imports:

```js
import PageHeader from "../components/ui/PageHeader.vue";
```

- [ ] **Step 5: Verify in the browser**

Navigate to `/analytics` as a user with activity data. Expected: each of the 3 chart sections shows a
1-sentence gray explanation under its heading, bar chart colors visually match primary/secondary/accent/
success/warning used elsewhere in the app. No console errors.

- [ ] **Step 6: Commit**

```bash
git add client/src/pages/AnalyticsPage.vue client/src/locales/en.js
git commit -m "feat: add chart explanations + re-theme colors on Analytics page"
```

---

## Task 9: Settings — consistent cards, StatusBadge for verification, avatar bug fix

**Files:**
- Modify: `client/vite.config.js` (avatar bug root-cause fix)
- Modify: `client/src/pages/SettingsPage.vue`
- Modify: `client/src/layouts/AppShell.vue`
- Modify: `client/src/layouts/AdminShell.vue`
- Modify: `client/src/locales/en.js` (no new keys — reuses existing `settings.verify`/`settings.verified`
  copy through `StatusBadge`'s `label` prop)

**Interfaces:**
- Consumes: `PageHeader` (Task 4), `StatusBadge` (Task 3).

- [ ] **Step 1: Fix the avatar dev-proxy root cause**

`server/src/services/auth/avatars.js` returns a server-relative `/uploads/avatars/<uuid>.webp` path;
`server/src/app.js:109` serves `/uploads` as static files from the same Express server that serves `/api`.
The Vite dev server's proxy only forwards `/api`, so in dev the browser requests the image from the wrong
origin. Add a matching `/uploads` proxy entry to `client/vite.config.js`:

```js
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
```

- [ ] **Step 2: Add an `@error` fallback to all three `pictureUrl` `<img>` usages**

In `client/src/layouts/AppShell.vue`, replace line 42:

```vue
            <img v-if="auth.user?.pictureUrl && !avatarLoadFailed" :src="auth.user.pictureUrl" alt="" class="w-8 h-8 rounded-full object-cover shrink-0" @error="avatarLoadFailed = true" />
            <span v-else class="flex items-center justify-center w-8 h-8 rounded-full bg-gradient-to-br from-primary to-secondary text-white text-xs font-bold shrink-0">
```

Add `const avatarLoadFailed = ref(false);` to `AppShell.vue`'s `<script setup>` (alongside the existing
`const initials = computed(...)` block).

Apply the identical pattern to `client/src/layouts/AdminShell.vue:43` (same `avatarLoadFailed` ref added to
its own script block — these are two separate component instances, not shared state).

For `client/src/pages/SettingsPage.vue:13`, replace:

```vue
          <img v-if="auth.user?.pictureUrl && !avatarLoadFailed" :src="auth.user.pictureUrl" alt="" class="w-full h-full object-cover" @error="avatarLoadFailed = true" />
          <span v-else>{{ avatarInitials }}</span>
```

Add `const avatarLoadFailed = ref(false);` near `avatarInitials` in `SettingsPage.vue`'s script block. Also
reset it to `false` inside `onAvatarSelected`'s success path (right after `await auth.uploadAvatar(file);`,
before the `toast.success(...)` line) — a freshly-uploaded image should get a clean render attempt rather
than staying stuck on a stale failure from before the upload.

- [ ] **Step 3: Replace `PageHeader` and the Verify/Verified button with `StatusBadge`**

Replace `SettingsPage.vue` lines 1–4:

```vue
<template>
  <div class="max-w-2xl mx-auto px-4 sm:px-6 py-8">
    <PageHeader :title="t('nav.settings')" :subtitle="t('settings.pageSubtitle')" />
```

Replace the email-verification block, original lines 38–45:

```vue
          <div class="flex items-center gap-2">
            <input id="settings-email" :value="auth.user?.email" disabled class="input-field opacity-60 cursor-not-allowed" />
            <StatusBadge v-if="auth.user?.emailVerified" variant="success" :label="t('settings.verified')" />
            <StatusBadge v-else variant="pending" :label="resending ? t('settings.sending') : resendCooldown > 0 ? t('settings.resendCooldown', { seconds: resendCooldown }) : t('settings.verify')">
              <button v-if="!resending && resendCooldown === 0" type="button" class="ml-1 underline hover:no-underline" @click="resendVerification">{{ t("settings.verify") }}</button>
            </StatusBadge>
          </div>
```

(The pending badge's `label` shows the current state text — "Sending…" or a cooldown countdown — and, only
when neither is active, an inline "Verify" link inside the badge itself triggers `resendVerification`,
replacing the old bare clickable badge with a clearer split between status display and action.)

- [ ] **Step 4: Add the new imports**

Add to `SettingsPage.vue`'s `<script setup>` imports:

```js
import PageHeader from "../components/ui/PageHeader.vue";
import StatusBadge from "../components/ui/StatusBadge.vue";
```

Add `import { ref } from "vue";` is already present (line 241 imports `reactive, ref, computed, onMounted,
onUnmounted` — `ref` already available, no import change needed there). Add `const avatarLoadFailed =
ref(false);` near the top of the script block, after `const avatarInitials = computed(...)` (original line
275).

- [ ] **Step 5: Verify in the browser (repro-then-fix for the avatar bug specifically)**

Before the fix: confirm the bug reproduces — navigate to `/settings` as a logged-in user with a
`pictureUrl` set (or upload one), observe the broken-image icon in dev.
After Step 1's proxy fix: **restart the dev server** (`preview_stop` then `preview_start` — a `vite.config.js`
change isn't hot-reloaded), navigate to `/settings` again. Expected: the avatar now renders correctly.
Then verify the fallback independently: temporarily point `pictureUrl` at a nonexistent path (via
`javascript_tool` mutating the auth store, or by testing with a manually-corrupted `uploads/avatars/` file)
and confirm the `@error` handler flips to the initials avatar instead of a broken-image icon, in all three
locations (header dropdown, admin header dropdown, Settings profile section).
Also verify the `StatusBadge` verify/verified states render correctly for both a verified and unverified
test account.

- [ ] **Step 6: Commit**

```bash
git add client/vite.config.js client/src/layouts/AppShell.vue client/src/layouts/AdminShell.vue client/src/pages/SettingsPage.vue
git commit -m "fix: avatar rendering (dev proxy + graceful fallback) and redesign Settings verification UI"
```

---

## Plan Self-Review

**1. Spec coverage:**
- Design tokens (typography/color/shadow/radius) — Task 1. ✅
- Shared primitives (StatsCard upgrade, StatusBadge, PageHeader; Skeleton primitive folded into StatsCard's
  own skeleton branch + the pre-existing global `.skeleton` class, not a separate component — the spec's
  "Skeleton.vue" line item is satisfied by reusing what already exists rather than adding a redundant
  wrapper with no other consumer yet). — Tasks 2–4. ✅
- Landing Page mesh gradient + spacing — Task 5. ✅
- Dashboard full-width + simplified stats + 4 widgets — Task 6. ✅
- Upload page step hierarchy + dropzone — Task 7. ✅ (Determinate upload-progress bar: already implemented
  pre-existing at original `UploadPage.vue:118-123`, confirmed working, no task needed — noted here so it's
  not mistaken for a gap.)
- Analytics chart explanations + re-theming — Task 8. ✅
- Settings cards/StatusBadge + avatar bug fix — Task 9. ✅
- Admin Panel, cross-cutting responsive/consistency pass — explicitly deferred to a follow-up plan (Scope
  note above), not a gap.

**2. Placeholder scan:** No TBD/TODO markers; every step shows complete, real code grounded in the files as
read during planning (not guessed).

**3. Type/name consistency:** `StatusBadge`'s `variant` prop values (`success`/`warning`/`danger`/`neutral`/
`pending`) are used identically in Task 9 as defined in Task 3. `PageHeader`'s `title`/`subtitle` props and
`actions` slot name match between Task 4's definition and every consuming task (6, 7, 8, 9). `StatsCard`'s
new `loading` prop (Task 2) matches its usage in Task 6. Dashboard widget components' shared `packages`
prop name is consistent across all four (Task 6, steps 2–5).

---

**Plan complete and saved to `docs/superpowers/plans/2026-07-28-app-wide-ui-ux-redesign.md`.**
