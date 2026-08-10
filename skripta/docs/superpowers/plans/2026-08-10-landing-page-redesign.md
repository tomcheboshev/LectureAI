# Landing Page Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign `LandingPage.vue`'s hero (asymmetric split with an enlarged `AiCore` centerpiece over the
existing starfield background), replace the fabricated testimonials with a real "See it in action" product
preview, diversify the features grid into a bento layout, add a connecting line to How it works, and close
the SEO gaps found in the pre-work audit (missing `organizationSchema`/`websiteSchema`/`faqPageSchema`).

**Architecture:** All changes are contained to `client/src/pages/LandingPage.vue` and
`client/src/locales/en.js`, reusing existing shared components (`GenerationBackground`, `AiCore`,
`v-reveal`) and existing design tokens (`style.css`'s `@theme` block) — no new dependencies, no new shared
components, no changes to `MarketingHeader`/`MarketingFooter`/routing.

**Tech Stack:** Vue 3 `<script setup>`, Tailwind v4 utility classes, existing `useThreeScene.js` (Three.js,
already lazy-loaded), existing `v-reveal` IntersectionObserver directive, `@unhead/vue` via `useSeoMeta.js`.

## Global Constraints

- App is **English-only by deliberate design** (`useI18n.js`) — do not add a second locale file or
  `hreflang` markup. All copy goes through `en.js`'s `t()` keys, matching every existing string on this page.
- Icons stay `@heroicons/vue/24/outline` — the icon set used everywhere else in this app. Do not introduce
  a second icon library.
- Page stays single-theme dark (`bg-canvas-dark text-white` on the root `<div>`) — do not add `dark:`
  variant classes to this page, it is intentionally not part of the site's light/dark toggle.
- No `window.addEventListener("scroll", ...)` anywhere — use the existing `v-reveal` directive
  (`client/src/composables/useScrollReveal.js`) for any new scroll-triggered reveal.
- No new npm dependencies.
- `VITE_SITE_URL` stays untouched (still `example.com` fallback) — out of scope, no production domain
  exists yet.
- No analytics/tracking additions — out of scope.
- Every new animation must respect `prefers-reduced-motion`; `useThreeScene.js` already gates Three.js
  motion globally and `.reveal-init`/`.reveal-visible` in `style.css` already gates `v-reveal` motion — reuse
  both, do not add a third reduced-motion mechanism.
- This app has no client-side test runner (`client/CLAUDE.md`: no test/lint/format scripts exist) — every
  task's verification step is a manual check against the running dev server via the browser preview tools,
  not an automated test.

---

### Task 1: Add missing JSON-LD schemas (Organization, WebSite, FAQPage)

**Files:**
- Modify: `client/src/pages/LandingPage.vue:176-203` (script setup, imports + `useSeoMeta` call)

**Interfaces:**
- Consumes: `organizationSchema()`, `websiteSchema()`, `faqPageSchema(items)` from
  `client/src/seo/schema.js` (all three already exist and are exported, currently unused by this page).
  `faqPageSchema` expects `items: [{ question: string, answer: string }]`.
- Produces: no new exports — this task only changes what `LandingPage.vue` passes into
  `useSeoMeta({ structuredData })`.

- [ ] **Step 1: Add the new schema imports and build the FAQ schema items array**

In `client/src/pages/LandingPage.vue`, change the import line:

```js
import { softwareApplicationSchema } from "../seo/schema.js";
```

to:

```js
import { organizationSchema, websiteSchema, faqPageSchema, softwareApplicationSchema } from "../seo/schema.js";
```

Then, directly above the existing `const faq = [...]` array declaration near the bottom of the script,
leave `faq` as-is but add a new derived array right after it:

```js
const faq = [
  { key: "timestamps" },
  { key: "whatToPaste" },
  { key: "followUp" },
  { key: "dataPrivate" },
];

const faqSchemaItems = faq.map((f) => ({
  question: t(`landing.faq.${f.key}.q`),
  answer: t(`landing.faq.${f.key}.a`),
}));
```

- [ ] **Step 2: Pass all four schemas into `useSeoMeta`**

Change:

```js
useSeoMeta({
  title: t("seo.landing.title"),
  description: t("seo.landing.description"),
  canonicalPath: "/",
  structuredData: [softwareApplicationSchema(PRICING_PLANS)],
});
```

to:

```js
useSeoMeta({
  title: t("seo.landing.title"),
  description: t("seo.landing.description"),
  canonicalPath: "/",
  structuredData: [organizationSchema(), websiteSchema(), softwareApplicationSchema(PRICING_PLANS), faqPageSchema(faqSchemaItems)],
});
```

Note `faqSchemaItems` must be declared before this call executes at module-eval time in `<script setup>` —
keep the `useSeoMeta(...)` call below the `const faq = [...]` / `const faqSchemaItems = ...` declarations
(same relative order already used for `features`/`steps` below `useSeoMeta` today — move `faq` and
`faqSchemaItems` above the `useSeoMeta` call specifically, everything else can stay where it is).

- [ ] **Step 3: Verify in the browser**

Start the dev server (repo root, so the API proxy works): `npm run dev`. Open `/` in the browser preview.
Use `read_network_requests` or `javascript_tool` to run:

```js
[...document.querySelectorAll('script[type="application/ld+json"]')].map(s => JSON.parse(s.textContent)["@type"])
```

Expected output: `["Organization", "WebSite", "SoftwareApplication", "FAQPage"]` (order matches the array
passed to `structuredData`). Confirm the `FAQPage` entry's `mainEntity` has 4 items whose `name`/`text`
match the visible FAQ accordion text on the page.

- [ ] **Step 4: Commit**

```bash
git add client/src/pages/LandingPage.vue
git commit -m "feat: add Organization/WebSite/FAQPage JSON-LD to landing page"
```

---

### Task 2: Remove fabricated testimonials

**Files:**
- Modify: `client/src/pages/LandingPage.vue:117-133` (template, Testimonials section), `:223-227` (script,
  `testimonials` const)
- Modify: `client/src/locales/en.js:369-374` (`landing.testimonials` block)

**Interfaces:**
- Consumes: none.
- Produces: none. This is a pure removal — Task 4 builds the replacement section from scratch, it does not
  reuse anything defined here.

- [ ] **Step 1: Remove the Testimonials template section**

In `client/src/pages/LandingPage.vue`, delete this entire `<section>` block:

```html
    <!-- Testimonials -->
    <section class="max-w-6xl mx-auto px-6 py-24 sm:py-32">
      <div v-reveal class="text-center mb-14">
        <h2 class="font-display font-bold text-3xl sm:text-4xl mb-3">{{ t("landing.testimonials.heading") }}</h2>
      </div>
      <div class="grid sm:grid-cols-3 gap-5">
        <div v-for="(ts, i) in testimonials" :key="ts.key" v-reveal="i * 80" class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-6 hover:border-white/[0.15] transition">
          <p class="text-sm text-white/60 mb-4">"{{ t(`landing.testimonials.${ts.key}.quote`) }}"</p>
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-full bg-gradient-to-br from-primary to-accent flex items-center justify-center text-white text-xs font-bold">{{ ts.initials }}</div>
            <div>
              <p class="text-sm font-semibold text-white/85">{{ ts.name }}</p>
              <p class="text-xs text-white/40">{{ t(`landing.testimonials.${ts.key}.role`) }}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
```

- [ ] **Step 2: Remove the `testimonials` script constant**

Delete:

```js
const testimonials = [
  { key: "ana", name: "Ana K.", initials: "AK" },
  { key: "marko", name: "Marko P.", initials: "MP" },
  { key: "ivana", name: "Ivana T.", initials: "IT" },
];
```

- [ ] **Step 3: Remove the `landing.testimonials` i18n block**

In `client/src/locales/en.js`, delete:

```js
    testimonials: {
      heading: "Built for how students actually study",
      ana: { role: "Computer Science student", quote: "I paste the recording transcript right after class and I've got a quiz ready before I even leave the building." },
      marko: { role: "Self-taught developer", quote: "The flashcards + practice tasks combo is exactly how I wanted to review long tutorials." },
      ivana: { role: "Graduate student", quote: "Turns messy auto-generated captions into something I can actually study from." },
    },
```

- [ ] **Step 4: Verify in the browser**

With the dev server running, reload `/`. Confirm the page flows directly from "How it works" to "FAQ" with
no testimonials section, and the browser console has no `t(...)` missing-key warnings (this codebase's
`t()` returns the raw key string on a miss rather than throwing, so also visually scan the page for any
literal `landing.testimonials.*`-looking text, which would indicate a leftover reference).

- [ ] **Step 5: Commit**

```bash
git add client/src/pages/LandingPage.vue client/src/locales/en.js
git commit -m "fix: remove fabricated testimonials from landing page"
```

---

### Task 3: Hero redesign — asymmetric split with AiCore centerpiece

**Files:**
- Modify: `client/src/pages/LandingPage.vue:12-58` (Hero section template), script imports/setup around
  `:167-196`

**Interfaces:**
- Consumes: `AiCore.vue` (`client/src/components/generation/AiCore.vue`), props `progress: Number` (0-100),
  `state: String` (`"queued" | "extracting" | "generating" | "waiting_for_ai" | "completed" | "failed"`).
  Sizes itself off `canvas.parentElement`'s `clientWidth`/`clientHeight` via `useThreeScene.js`'s
  `ResizeObserver` — no explicit size prop, just give it a sized wrapper `div`.
- Produces: none consumed by later tasks (the three removed floating-card `<div>`s are visually retired
  here; Task 4 writes new, different markup for the "See it in action" section rather than reusing these).

- [ ] **Step 1: Import `AiCore`**

In `client/src/pages/LandingPage.vue`'s script setup, add alongside the existing
`GenerationBackground` import:

```js
import GenerationBackground from "../components/generation/GenerationBackground.vue";
import AiCore from "../components/generation/AiCore.vue";
```

- [ ] **Step 2: Replace the Hero section template**

Replace the entire existing Hero `<section>` (from `<!-- Hero -->` through its closing `</section>`,
currently containing the centered badge/h1/p/CTAs and the three floating mock cards) with:

```html
    <!-- Hero -->
    <section class="relative max-w-6xl mx-auto px-6 pt-20 pb-24 overflow-hidden">
      <div class="absolute inset-0 -z-10">
        <GenerationBackground :progress="55" :intensity="heroIntensity" />
        <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,var(--color-canvas-dark)_75%)]"></div>
      </div>

      <div class="grid lg:grid-cols-[1.1fr_1fr] items-center gap-10">
        <div class="text-left">
          <span class="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/20 bg-cyan-400/5 text-cyan-300 text-xs font-semibold px-3 py-1 mb-6 animate-fade-up">
            <SparklesIcon class="w-3.5 h-3.5" /> {{ t("landing.hero.badge") }}
          </span>
          <h1 class="font-display font-extrabold text-4xl sm:text-display-2xl leading-[1.05] tracking-tight mb-6 animate-fade-up" style="animation-delay:.05s">
            {{ t("landing.hero.titleLine1") }}
            <span class="bg-gradient-to-r from-primary via-cyan-400 to-accent bg-clip-text text-transparent">{{ t("landing.hero.titleHighlight") }}</span>
          </h1>
          <p class="text-lg text-white/50 max-w-xl mb-10 animate-fade-up" style="animation-delay:.1s">
            {{ t("landing.hero.subtitle") }}
          </p>
          <div class="flex flex-wrap items-center gap-3 animate-fade-up" style="animation-delay:.15s">
            <button class="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-primary/30 hover:bg-primary-hover hover:-translate-y-0.5 transition" @click="router.push('/new')">
              {{ t("landing.hero.generateCta") }} <ArrowRightIcon class="w-5 h-5" />
            </button>
            <button class="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3.5 text-base font-semibold text-white hover:bg-white/5 transition" @click="scrollToHowItWorks">
              {{ t("landing.hero.secondaryCta") }}
            </button>
          </div>
        </div>

        <div class="relative h-56 sm:h-72 lg:h-96" aria-hidden="true">
          <AiCore :progress="72" state="generating" />
        </div>
      </div>
    </section>
```

Notes on this change: `text-center`/`mx-auto` are dropped from the left column (now left-aligned, matching
the anti-center-bias call in the design spec); the `<p class="sub">` `max-w` changed from `max-w-2xl
mx-auto` to `max-w-xl` since it no longer needs to look good centered; the right column is `aria-hidden`
since `AiCore`'s canvas is purely decorative (same treatment `GenerationBackground`'s canvas already gets).
`AiCore` is given a sized wrapper (`h-56 sm:h-72 lg:h-96`, `relative`) so `useThreeScene.js`'s
`ResizeObserver` (reads `canvas.parentElement.clientWidth/clientHeight`) sizes the scene correctly — do not
add an explicit width/height prop to `AiCore`, it doesn't have one.

- [ ] **Step 3: Verify in the browser**

Reload `/`. Confirm: headline/CTAs are left-aligned on desktop width, a rotating glowing icosahedron with an
orbiting ring renders in the right column sized to roughly match the left column's text block height, and
the starfield background still renders behind both columns. Resize to a mobile width (375px) and confirm
the grid collapses to a single column with the AiCore visual below the text (default `grid` stacking with
no explicit mobile override needed here since `lg:grid-cols-[...]` only applies at `lg`). Check the browser
console for Three.js/WebGL errors.

- [ ] **Step 4: Commit**

```bash
git add client/src/pages/LandingPage.vue
git commit -m "feat: redesign landing hero as asymmetric split with AiCore centerpiece"
```

---

### Task 4: Replace testimonials slot with a "See it in action" product preview

**Files:**
- Modify: `client/src/pages/LandingPage.vue` (insert new section where Testimonials used to be, between
  How it works and FAQ)
- Modify: `client/src/locales/en.js:332-351` (`landing.hero` block — remove now-unused `mock*` keys),
  add new `landing.seeInAction` block after `landing.howItWorks`

**Interfaces:**
- Consumes: no shared components — reuses `FlashcardDeck.vue`'s exact visual treatment (`border-2
  border-slate-900 dark:border-white/20 ... shadow-[4px_4px_0_var(--color-primary)]`) as inert preview
  markup, the same pattern the *old* hero mock cards already used (see the removed markup's original code
  comment in Task 3 — this is an established convention in this file, not a new one). Not a live embed of
  `FlashcardDeck`/`QuizPlayer` (those need real package data and, for `FlashcardDeck`, a `packageId` used
  for an authenticated "mark learned" API call — wrong fit for an unauthenticated public marketing page).
- Produces: none.

- [ ] **Step 1: Move the hero's mock-card copy into a new `seeInAction` i18n block**

In `client/src/locales/en.js`, remove these six keys from `landing.hero`:

```js
      mockQuizLabel: "Quiz · 3/5",
      mockQuizQuestion: "What does the halting problem prove?",
      mockFlashcardLabel: "Flashcard",
      mockFlashcardTerm: "Turing Machine",
      mockFlashcardDef: "A mathematical model of computation…",
      mockPathLabel: "Learning path",
      mockPathText: "Level 3 unlocked. Two chapters to go for your streak badge.",
```

`landing.hero` should read (unchanged keys only):

```js
    hero: {
      badge: "AI-powered study packages",
      titleLine1: "Turn any lecture, PDF, or video into a",
      titleHighlight: "complete study kit",
      subtitle: "Upload a PDF, slides, or a YouTube link. Get chapters, concepts, a quiz, flashcards, and a learning path built for you.",
      generateCta: "Generate my study kit",
      secondaryCta: "See how it works",
      trust: {
        noCard: "No credit card required",
        privacy: "Your files stay private, never shared",
        freePlan: "Free plan available",
      },
    },
```

Then add a new top-level key inside `landing`, directly after the `howItWorks` block and before where
`testimonials` used to be:

```js
    seeInAction: {
      heading: "See it in action",
      subheading: "A real quiz question, a real flashcard, a real level from the learning path.",
      quizLabel: "Quiz",
      quizQuestion: "What does the halting problem prove?",
      quizOptionCorrect: "No algorithm can decide, for every program, whether it halts.",
      quizOptionWrong: "Every program eventually halts given enough time.",
      quizExplanation: "Correct — Turing proved no general algorithm can solve this for all program/input pairs.",
      flashcardLabel: "Flashcard",
      flashcardTerm: "Turing Machine",
      flashcardDef: "A mathematical model of computation that manipulates symbols on a tape according to a set of rules.",
      pathLabel: "Learning path",
      pathLevel: "Level 3",
      pathHint: "Two chapters to go for your streak badge.",
    },
```

- [ ] **Step 2: Insert the new section template**

In `client/src/pages/LandingPage.vue`, in the spot where the Testimonials `<section>` used to sit (between
"How it works" and "FAQ"), insert:

```html
    <!-- See it in action -->
    <section class="max-w-6xl mx-auto px-6 py-24 sm:py-32">
      <div v-reveal class="text-center mb-14">
        <h2 class="font-display font-bold text-3xl sm:text-4xl mb-3">{{ t("landing.seeInAction.heading") }}</h2>
        <p class="text-white/45 max-w-xl mx-auto">{{ t("landing.seeInAction.subheading") }}</p>
      </div>
      <div class="grid lg:grid-cols-2 gap-5">
        <div v-reveal class="lg:row-span-2 rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-6">
          <p class="text-xs font-semibold text-cyan-300 mb-3">{{ t("landing.seeInAction.quizLabel") }}</p>
          <h3 class="text-lg font-display font-bold mb-4">{{ t("landing.seeInAction.quizQuestion") }}</h3>
          <div class="flex flex-col gap-2.5 mb-4">
            <div class="text-left px-4 py-3 rounded-xl border-2 border-success/40 bg-success/5 text-success text-sm font-medium">{{ t("landing.seeInAction.quizOptionCorrect") }}</div>
            <div class="text-left px-4 py-3 rounded-xl border-2 border-white/10 text-white/50 text-sm font-medium">{{ t("landing.seeInAction.quizOptionWrong") }}</div>
          </div>
          <p class="text-sm text-white/50">{{ t("landing.seeInAction.quizExplanation") }}</p>
        </div>

        <div v-reveal="80" class="rounded-2xl bg-surface-dark border-2 border-white/20 shadow-[4px_4px_0_var(--color-primary)] p-6">
          <p class="text-xs font-semibold text-indigo-300 mb-3">{{ t("landing.seeInAction.flashcardLabel") }}</p>
          <p class="text-base font-semibold mb-1.5">{{ t("landing.seeInAction.flashcardTerm") }}</p>
          <p class="text-sm text-white/45">{{ t("landing.seeInAction.flashcardDef") }}</p>
        </div>

        <div v-reveal="160" class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-6">
          <p class="text-xs font-semibold text-cyan-300 mb-3">{{ t("landing.seeInAction.pathLabel") }}</p>
          <div class="flex items-center gap-2 mb-2">
            <span class="w-7 h-7 rounded-full flex items-center justify-center border-2 border-primary bg-primary/10 text-primary font-mono text-xs font-bold">3</span>
            <p class="text-sm font-semibold">{{ t("landing.seeInAction.pathLevel") }}</p>
          </div>
          <p class="text-sm text-white/45">{{ t("landing.seeInAction.pathHint") }}</p>
        </div>
      </div>
    </section>
```

This is a 2-column, 3-cell bento (quiz card spans both rows on the left, flashcard + path stack on the
right) — an intentionally different layout family from the Features grid above it, per the
section-layout-repetition rule.

- [ ] **Step 3: Verify in the browser**

Reload `/`. Confirm the new section renders between "How it works" and "FAQ", the quiz card's "correct"
option is visually distinct (green border/text) from the "wrong" one, the flashcard tile has the same
offset-shadow treatment as the rest of the app's real flashcards, and all three tiles fade/slide in on
scroll (via `v-reveal`, staggered). Confirm no leftover `mockQuiz*`/`mockFlashcard*`/`mockPath*` references
remain anywhere in `LandingPage.vue` (grep the file).

- [ ] **Step 4: Commit**

```bash
git add client/src/pages/LandingPage.vue client/src/locales/en.js
git commit -m "feat: add See it in action section to landing page"
```

---

### Task 5: Features section — bento layout

**Files:**
- Modify: `client/src/pages/LandingPage.vue:76-97` (Features section template), `:208-215` (`features`
  script constant)

**Interfaces:**
- Consumes: none new.
- Produces: none.

- [ ] **Step 1: Reorder and flag the featured tile in the `features` constant**

Replace:

```js
const features = [
  { key: "chapterSummaries", icon: BookOpenIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "coreConcepts", icon: AcademicCapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "autoQuiz", icon: ClipboardDocumentCheckIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "flashcards", icon: RectangleStackIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "practiceTasks", icon: ListBulletIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "learningPath", icon: MapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
];
```

with (moving `learningPath` first and marking it `featured`):

```js
const features = [
  { key: "learningPath", icon: MapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300", featured: true },
  { key: "chapterSummaries", icon: BookOpenIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "coreConcepts", icon: AcademicCapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "autoQuiz", icon: ClipboardDocumentCheckIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "flashcards", icon: RectangleStackIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "practiceTasks", icon: ListBulletIcon, tint: "bg-primary/10", color: "text-indigo-300" },
];
```

- [ ] **Step 2: Change the Features grid to a bento layout**

Replace:

```html
      <div class="relative grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
        <div
          v-for="(f, i) in features"
          :key="f.key"
          v-reveal="i * 80"
          class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-6 hover:-translate-y-1 hover:border-cyan-400/25 hover:shadow-[0_0_32px_-8px_rgba(34,211,238,0.25)] transition"
        >
          <div class="w-11 h-11 rounded-xl flex items-center justify-center mb-4" :class="f.tint">
            <component :is="f.icon" class="w-5.5 h-5.5" :class="f.color" />
          </div>
          <h3 class="font-display font-bold mb-1.5">{{ t(`landing.features.${f.key}.title`) }}</h3>
          <p class="text-sm text-white/45">{{ t(`landing.features.${f.key}.desc`) }}</p>
        </div>
      </div>
```

with:

```html
      <div class="relative grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
        <div
          v-for="(f, i) in features"
          :key="f.key"
          v-reveal="i * 80"
          class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-6 hover:-translate-y-1 hover:border-cyan-400/25 hover:shadow-[0_0_32px_-8px_rgba(34,211,238,0.25)] transition flex flex-col"
          :class="f.featured ? 'lg:col-span-2 lg:row-span-2 justify-center' : ''"
        >
          <div class="w-11 h-11 rounded-xl flex items-center justify-center mb-4" :class="f.tint">
            <component :is="f.icon" class="w-5.5 h-5.5" :class="f.color" />
          </div>
          <h3 class="font-display font-bold mb-1.5" :class="f.featured ? 'text-xl' : ''">{{ t(`landing.features.${f.key}.title`) }}</h3>
          <p class="text-sm text-white/45" :class="f.featured ? 'max-w-sm mb-5' : ''">{{ t(`landing.features.${f.key}.desc`) }}</p>

          <div v-if="f.featured" class="flex items-center gap-2">
            <span v-for="n in 4" :key="n" class="w-7 h-7 rounded-full flex items-center justify-center border-2 font-mono text-[11px] font-bold" :class="n <= 2 ? 'border-primary bg-primary/10 text-primary' : 'border-white/10 text-white/30'">{{ n }}</span>
            <span class="flex-1 h-0.5 bg-white/10 mx-1"></span>
            <span class="text-[11px] text-white/35 font-mono">4 levels</span>
          </div>
        </div>
      </div>
```

With 6 items and the first one spanning `lg:col-span-2 lg:row-span-2` (4 cells) in a `lg:grid-cols-3` grid,
the remaining 5 single-cell items fill the other 5 cells exactly (3x3 = 9 cells total, 4 + 5 = 9, no gaps).
Below `lg` the `col-span`/`row-span` classes don't apply, so it collapses to the existing
`sm:grid-cols-2`/single-column responsive behavior untouched.

- [ ] **Step 3: Verify in the browser**

Reload `/`, check desktop width: the Learning Path tile should be visibly larger (spanning a 2x2 block, top
left) with its small level-progress row (4 numbered circles + "4 levels" label) rendering only on that
tile. Confirm no empty grid cells (inspect the section visually for gaps). Check tablet width (768px) and
mobile width (375px): grid should collapse to 2 columns then 1 column with the featured tile no longer
spanning.

- [ ] **Step 4: Commit**

```bash
git add client/src/pages/LandingPage.vue
git commit -m "feat: convert landing features grid to bento layout"
```

---

### Task 6: How it works — connecting line

**Files:**
- Modify: `client/src/pages/LandingPage.vue:99-114` (How it works section template)

**Interfaces:**
- Consumes: none new.
- Produces: none.

- [ ] **Step 1: Add a connecting line behind the three numbered steps**

Replace:

```html
      <div class="grid sm:grid-cols-3 gap-8">
        <div v-for="(s, i) in steps" :key="s.key" v-reveal="i * 120" class="relative text-center">
          <div class="w-12 h-12 mx-auto rounded-full bg-gradient-to-br from-primary to-accent text-white font-display font-bold flex items-center justify-center mb-4 shadow-lg shadow-primary/20 animate-pulse-glow">
            {{ i + 1 }}
          </div>
          <h3 class="font-display font-bold mb-1.5">{{ t(`landing.howItWorks.${s.key}.title`) }}</h3>
          <p class="text-sm text-white/45">{{ t(`landing.howItWorks.${s.key}.desc`) }}</p>
        </div>
      </div>
```

with:

```html
      <div class="relative grid sm:grid-cols-3 gap-8">
        <div v-reveal="60" class="hidden sm:block absolute top-6 left-[16.66%] right-[16.66%] h-px bg-gradient-to-r from-primary/40 via-accent/40 to-primary/40"></div>
        <div v-for="(s, i) in steps" :key="s.key" v-reveal="i * 120" class="relative text-center">
          <div class="w-12 h-12 mx-auto rounded-full bg-gradient-to-br from-primary to-accent text-white font-display font-bold flex items-center justify-center mb-4 shadow-lg shadow-primary/20 animate-pulse-glow">
            {{ i + 1 }}
          </div>
          <h3 class="font-display font-bold mb-1.5">{{ t(`landing.howItWorks.${s.key}.title`) }}</h3>
          <p class="text-sm text-white/45">{{ t(`landing.howItWorks.${s.key}.desc`) }}</p>
        </div>
      </div>
```

The line is a single absolutely-positioned element spanning from the middle of step 1's circle to the
middle of step 3's circle (`left`/`right` offsets computed from the 3-column grid's `16.66%` gutter plus
half the circle's own horizontal margin), sitting behind the circles (`top-6` matches the circle's vertical
center, circles render after it in DOM order so they paint on top without needing `z-index`). It fades in
via the same `v-reveal` directive as everything else, no new animation mechanism. Hidden below `sm` since
a vertically-stacked mobile layout has no horizontal line to draw.

- [ ] **Step 2: Verify in the browser**

Reload `/`, desktop width: confirm a thin horizontal gradient line runs behind the three step circles,
vertically centered on them, fading in on scroll. Mobile width (375px): confirm the line is hidden and the
three steps stack normally with no visual artifact.

- [ ] **Step 3: Commit**

```bash
git add client/src/pages/LandingPage.vue
git commit -m "feat: add connecting line to How it works section"
```

---

### Task 7: Full-page verification pass

**Files:** none (verification only).

**Interfaces:** none.

- [ ] **Step 1: Production-build smoke check**

From `client/`, run:

```bash
npm run build
```

Expected: build succeeds (includes the SSR prerender pass for `/` per `client/CLAUDE.md`) with no errors.
This is the most reliable way to confirm the JSON-LD/`useSeoMeta` changes from Task 1 don't break the
prerender step, since prerendering runs `LandingPage.vue`'s `<script setup>` in a Node SSR context.

- [ ] **Step 2: Full visual pass in the browser preview**

Start the dev server, open `/`. Using the browser preview tools:
- `read_console_messages` with `onlyErrors: true` — expect zero.
- `computer` screenshot at desktop width (1280px) and mobile width (375px, via `resize_window`).
- Scroll through the full page once to trigger every `v-reveal` element and confirm nothing pops in
  abruptly or stays invisible.
- `javascript_tool`: `matchMedia('(prefers-reduced-motion: reduce)').matches` — this normally reads
  `false` in the browser preview; the actual reduced-motion behavior was already verified structurally in
  Tasks 3 and 6 (both reuse `useThreeScene.js`'s and `v-reveal`'s existing gates rather than introducing new
  motion logic), so this step only needs to confirm the query itself resolves without throwing.

- [ ] **Step 3: Confirm no dead references**

```bash
grep -n "testimonials\|mockQuiz\|mockFlashcard\|mockPath" client/src/pages/LandingPage.vue client/src/locales/en.js
```

Expected: no matches (Task 2 removed `testimonials`, Task 4 removed the `mock*` keys).

- [ ] **Step 4: Final commit (only if any fixes were needed in Steps 1-3)**

```bash
git add -A
git commit -m "fix: address issues found in landing page redesign verification pass"
```

If Steps 1-3 found nothing to fix, skip this commit — the six commits from Tasks 1-6 are the complete
change set.
