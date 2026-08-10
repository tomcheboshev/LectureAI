# Landing page redesign

## Goal

Elevate `LandingPage.vue` from a solid but conventional SaaS layout into the site's strongest visual
moment, fix the concrete production-readiness gaps found in the pre-work audit, and remove content that
would embarrass the product in front of real visitors (fabricated testimonials).

This is a **redesign - preserve** (design-taste-frontend Section 11): the existing dark canvas + indigo/cyan
glass aesthetic, the shared `GenerationBackground`/`AiCore` Three.js components, and the `v-reveal`
IntersectionObserver reveal pattern are kept and pushed further, not replaced. Scope is the landing page
route (`/`) and the SEO/schema infrastructure it depends on. No changes to IA, nav labels, or other
marketing pages.

## Design read

Redesign of a dark, indigo/cyan "AI study tool" SaaS landing page for students, preserving its existing
Three.js-driven aesthetic and pushing it toward a more distinctive, less templated composition. Dial
reading of the current page: `DESIGN_VARIANCE 4` (centered hero, symmetric 3x2 feature grid), `MOTION
6` (fade-up cascades, floating cards, particle field), `DENSITY 4`. Target: `VARIANCE 6-7`, `MOTION 7`
(redesign-preserve: existing +1), `DENSITY 4` (unchanged).

Design system: Tailwind v4 utilities + `dark:`-equivalent CSS variable tokens already defined in
`style.css`'s `@theme` block (`--color-primary` `#4f46e5`, `--color-accent` `#06b6d4`, `--color-canvas-dark`
`#0b0e14`, `--color-surface-dark` `#131722`, `--font-display` Plus Jakarta Sans). Icons stay
`@heroicons/vue` (override of design-taste-frontend's default icon-library list, justified: every other
surface in this app — dashboard, admin, marketing — already standardizes on Heroicons; introducing a second
icon family only on the landing page would be a visible inconsistency for zero benefit). Animation stays
native CSS transforms/opacity + the existing `v-reveal` IntersectionObserver composable + Three.js for the
hero centerpiece — no Motion/GSAP (React-only / not in this stack); any new scroll-triggered reveal uses the
same IntersectionObserver pattern already in `useScrollReveal.js`, never a `scroll` event listener.

## Hero

Approved direction: **Concept A layout + Concept C background** (see the two published mockups reviewed in
chat). Asymmetric split, not centered:

- Left column: eyebrow badge, headline, subtext (kept under the 20-word cap), primary CTA ("Generate for
  free") + secondary CTA ("See how it works" — scrolls to `#how-it-works`, unchanged from today).
- Right column: a **larger** version of the `AiCore` glowing icosahedron + orbiting ring (currently only
  used in `GenerationExperience`), sized as the hero's primary visual anchor — this is the animation the
  user specifically wants foregrounded, not left as a background footnote.
- Background: `GenerationBackground`'s existing constellation particle field runs behind the whole hero
  (both columns), same component already in use today, same lazy `import("three")` pattern — not
  duplicated, not a second Three.js scene.
- The three floating mock cards (quiz/flashcard/path previews) currently in the hero are removed from the
  hero itself and repurposed into the new "See it in action" section below (see below) where they can be
  full, real, larger previews instead of small decorative footnotes.
- Copy ships through the existing `t()` i18n system in `en.js` (the app is English-only by deliberate
  design, see the SEO section below), same as every other string on this page today — the mockup was for
  visual review only, not a change to the i18n approach.
- `AiCore.vue` is reused as-is if its size scales cleanly via CSS/canvas resize; if the geometry reads too
  small when scaled up, extract a `size`-aware variant rather than forking a second copy of the Three.js
  setup.

## Trust strip

Unchanged. Already correctly placed *outside* the hero (design-taste-frontend's hero-stack-discipline rule
: a trust micro-strip belongs directly under the hero, never crammed inside it) and already states only
real, honest claims (no card required, privacy, free plan) rather than invented usage numbers.

## Features

Replace the current 3x2 grid of six visually-identical cards (a recognized generic "equal feature grid"
pattern) with a bento layout:

- One larger featured tile — **Learning Path** (`MapIcon`), the most differentiating feature versus a
  generic "AI summarizer" — gets a bigger tile with a small inline visual (a compact static preview of the
  level-map styling, not another full Three.js scene).
- The remaining five (chapter summaries, core concepts, auto quiz, flashcards, practice tasks) fill the
  rest of the grid at standard size, keeping the existing two-tone primary/accent icon tint system.
- Grid: `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` with the featured tile spanning 2 columns/2 rows on
  `lg`, collapsing to a normal single-column stack below `md` (explicit mobile fallback per
  design-taste-frontend 4.7). Corrected from an original `lg:grid-cols-4` draft during planning:
  4 (featured 2×2) + 5 singles = 9 cells, which only tiles evenly at `grid-cols-3` (a perfect 3×3) —
  `grid-cols-4` would have left an empty cell.

## How it works

Keeps the 3-step numbered format (the numbering is legitimate here — it's a real, ordered process: paste
transcript, AI builds, study your way — not a decorative "01/02/03" label). Adds a connecting line between
the three numbered circles, revealed via the same `v-reveal`/IntersectionObserver directive already used
elsewhere (a fade/slide-in on scroll, same as every other element on this page), not a new scroll-hijack
mechanism or a width-drawing animation.

## Testimonials removed, replaced with "See it in action"

Per the audit and the user's decision: the three fabricated testimonials (`Ana K.`, `Marko P.`, `Ivana T.`)
are deleted outright, not reworded or hidden. In their place, a new section shows the real product instead
of claiming social proof that doesn't exist yet:

- Three real UI fragments as inert preview cards (same convention the old hero mock cards already used —
  reusing a real component's exact CSS treatment as static markup, not a live embed and not a browser-chrome
  frame): a quiz question card, a flashcard (reusing `FlashcardDeck.vue`'s actual border/shadow treatment,
  same as today's hero mock already borrows it), and a Learning Path node preview.
- Asymmetric arrangement (one larger + two smaller, or a staggered offset grid), explicitly not another
  three-equal-cards row — the features section above it already uses that visual weight, so this section
  needs a different composition per design-taste-frontend's section-layout-repetition ban.
- These are real component snapshots/markup, not `<div>`-rectangle fake screenshots — reuse the actual
  Vue components (`FlashcardDeck`, a quiz option row, `LearningPathMap`'s node styling) rendered with
  representative static content, the same anti-fake-screenshot rule the rest of this skill enforces.
- Section heading: plain functional label ("See it in action" / localized equivalent), no "quietly trusted
  by"-style copy.

## FAQ

Unchanged visually. Adds `faqPageSchema(faq items)` to the `structuredData` array passed to `useSeoMeta` —
the builder already exists in `seo/schema.js` and is currently unused by this page.

## CTA section

Unchanged in structure; copy reviewed for the English pass to avoid duplicate CTA intent with the hero
(same "Generate for free" label reused intentionally at both hero and bottom-of-page, which is the expected
repeated-CTA pattern for a single scroll-length landing page, not a violation of the no-duplicate-intent
rule that guards against *different-looking* buttons with the same meaning).

## SEO / production-readiness fixes bundled into this pass

From the audit, the items that are in scope for the landing page itself:

1. Add `organizationSchema()` and `websiteSchema()` (both builders already exist, unused) alongside the
   existing `softwareApplicationSchema()` and the new `faqPageSchema()` in `LandingPage.vue`'s
   `structuredData` array.
2. Testimonials removal (above) doubles as the fabricated-content fix.

**Correction from the original audit:** the audit flagged `<html lang="en">` as wrong given the root
`CLAUDE.md`'s claim of en/mk locale support. That claim is stale — `useI18n.js` is English-only by
deliberate design (`stores/locale.js`'s mk switcher was removed; see the comment at the top of
`useI18n.js`). `lang="en"` in `index.html` is already correct. No `hreflang` work is needed since there is
no second language to alternate to. This item is dropped from scope.

**Explicitly out of scope for this pass** (flagged in the audit but not something code can fix here):
- `VITE_SITE_URL` stays a placeholder. The user confirmed no production domain is registered yet — this is
  a deploy-time env var, not something to hardcode a guess for. Documented here as a **hard launch
  blocker**: whoever deploys this must set `VITE_SITE_URL` to the real domain before going live, or
  canonical URLs, OG/Twitter cards, and `sitemap.xml` will all point at `example.com`.
- Analytics/conversion tracking (no GA/Plausible/etc. exists anywhere in the app today) — a bigger decision
  (which provider, privacy/consent implications) than this visual redesign should silently bundle in.

## Motion & accessibility

- All new motion (bento tile entrance, "See it in action" reveal, how-it-works connector) goes through the
  existing `v-reveal` IntersectionObserver directive — never a `window.addEventListener("scroll")`.
- `prefers-reduced-motion` handling already exists in `style.css` and `useThreeScene.js`; new CSS animations
  follow the same existing gate rather than introducing a second convention.
- Page stays single-theme (dark canvas only) — this is an intentional, already-existing commitment
  (`bg-canvas-dark text-white` on the root), not an oversight; the rest of the marketing site keeps normal
  light/dark support per `client/CLAUDE.md`, landing is the one deliberately fixed-dark page.

## Out of scope

- No IA/routing/nav changes.
- No analytics integration.
- No `VITE_SITE_URL` value (see above).
- No changes to `MarketingHeader`/`MarketingFooter` (shared across every marketing page).
- No icon library swap.
