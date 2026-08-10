<template>
  <div class="bg-[#05070f] text-white overflow-x-hidden">
    <!-- Nav — shared with every other marketing page (Features/Pricing/Blog/
         FAQ/About links + mobile drawer) so Landing isn't the one page on
         the site with no way to reach them. The in-page anchor sections
         below (#features/#how-it-works/#faq) stay as page CONTENT; they're
         no longer duplicated as nav shortcuts now that Features/FAQ are
         real standalone pages. `dark` is this page's own fixed aesthetic —
         every other marketing page keeps the normal light/dark theme. -->
    <MarketingHeader dark />

    <main>
    <!-- Hero -->
    <section class="relative max-w-6xl mx-auto px-6 pt-20 pb-24 text-center overflow-hidden">
      <div class="absolute inset-0 -z-10">
        <GenerationBackground :progress="55" :intensity="heroIntensity" />
        <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,#05070f_75%)]"></div>
      </div>

      <span class="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/20 bg-cyan-400/5 text-cyan-300 text-xs font-semibold px-3 py-1 mb-6 animate-fade-up">
        <SparklesIcon class="w-3.5 h-3.5" /> {{ t("landing.hero.badge") }}
      </span>
      <h1 class="font-display font-extrabold text-4xl sm:text-display-2xl leading-[1.05] tracking-tight mb-6 animate-fade-up" style="animation-delay:.05s">
        {{ t("landing.hero.titleLine1") }}
        <span class="bg-gradient-to-r from-primary via-cyan-400 to-accent bg-clip-text text-transparent">{{ t("landing.hero.titleHighlight") }}</span>
      </h1>
      <p class="text-lg text-white/50 max-w-2xl mx-auto mb-10 animate-fade-up" style="animation-delay:.1s">
        {{ t("landing.hero.subtitle") }}
      </p>
      <div class="flex flex-wrap items-center justify-center gap-3 animate-fade-up" style="animation-delay:.15s">
        <button class="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-primary/30 hover:bg-primary-hover hover:-translate-y-0.5 transition" @click="router.push('/new')">
          {{ t("landing.hero.generateCta") }} <ArrowRightIcon class="w-5 h-5" />
        </button>
        <button class="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3.5 text-base font-semibold text-white hover:bg-white/5 transition" @click="scrollToHowItWorks">
          {{ t("landing.hero.secondaryCta") }}
        </button>
      </div>

      <!-- floating mock cards — deliberately desynced (independent rotation + stagger)
           so the trio reads as three live pieces of a real product, not one animated
           unit. Flashcard mock borrows FlashcardDeck.vue's actual border/shadow
           treatment (border-2 + offset shadow) since it's previewing that exact
           component, not a generic glass card like its neighbors. -->
      <div class="relative mt-20 max-w-4xl mx-auto hidden md:block h-64">
        <div class="absolute left-0 top-6 w-56 -rotate-1 rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/[0.08] shadow-xl p-4 text-left animate-float">
          <p class="text-xs font-semibold text-cyan-300 mb-1">{{ t("landing.hero.mockQuizLabel") }}</p>
          <p class="text-sm font-medium text-white/85">{{ t("landing.hero.mockQuizQuestion") }}</p>
        </div>
        <div class="absolute right-0 top-0 w-60 rotate-1 rounded-2xl bg-surface-dark border-2 border-white/20 shadow-[4px_4px_0_var(--color-primary)] p-4 text-left animate-float" style="animation-delay:1.4s">
          <p class="text-xs font-semibold text-indigo-300 mb-1">{{ t("landing.hero.mockFlashcardLabel") }}</p>
          <p class="text-sm font-medium text-white/85">{{ t("landing.hero.mockFlashcardTerm") }}</p>
          <p class="text-xs text-white/40 mt-1">{{ t("landing.hero.mockFlashcardDef") }}</p>
        </div>
        <div class="absolute left-1/2 -translate-x-1/2 bottom-0 w-64 rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/[0.08] shadow-xl p-4 text-left animate-float" style="animation-delay:0.7s">
          <p class="text-xs font-semibold text-cyan-300 mb-1">{{ t("landing.hero.mockPathLabel") }}</p>
          <p class="text-sm text-white/60">{{ t("landing.hero.mockPathText") }}</p>
        </div>
      </div>
    </section>

    <!-- Trust strip — sits directly under the hero, not inside it (a trust
         micro-strip crammed into the hero itself competes with the primary CTA
         for the first glance). No usage/customer-count stat: this product has
         no real production traffic numbers to honestly cite yet, so this only
         states things that are true today rather than inventing a "12,000+
         students" figure. -->
    <section class="max-w-4xl mx-auto px-6 pb-16">
      <div v-reveal class="flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-sm text-white/45">
        <span class="inline-flex items-center gap-2"><CreditCardIcon class="w-4 h-4 text-cyan-400/70" />{{ t("landing.hero.trust.noCard") }}</span>
        <span class="inline-flex items-center gap-2"><ShieldCheckIcon class="w-4 h-4 text-cyan-400/70" />{{ t("landing.hero.trust.privacy") }}</span>
        <span class="inline-flex items-center gap-2"><CheckCircleIcon class="w-4 h-4 text-cyan-400/70" />{{ t("landing.hero.trust.freePlan") }}</span>
      </div>
    </section>

    <!-- Features -->
    <section id="features" class="relative max-w-6xl mx-auto px-6 py-24 sm:py-32 overflow-hidden">
      <div class="glow-orb glow-orb-primary" aria-hidden="true"></div>
      <div class="glow-orb glow-orb-cyan" aria-hidden="true"></div>
      <div v-reveal class="relative text-center mb-14">
        <h2 class="font-display font-bold text-3xl sm:text-4xl mb-3">{{ t("landing.features.heading") }}</h2>
        <p class="text-white/45 max-w-xl mx-auto">{{ t("landing.features.subheading") }}</p>
      </div>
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
    </section>

    <!-- How it works -->
    <section id="how-it-works" class="max-w-5xl mx-auto px-6 py-24 sm:py-32 scroll-mt-20">
      <div v-reveal class="text-center mb-14">
        <h2 class="font-display font-bold text-3xl sm:text-4xl mb-3">{{ t("landing.howItWorks.heading") }}</h2>
        <p class="text-white/45">{{ t("landing.howItWorks.subheading") }}</p>
      </div>
      <div class="grid sm:grid-cols-3 gap-8">
        <div v-for="(s, i) in steps" :key="s.key" v-reveal="i * 120" class="relative text-center">
          <div class="w-12 h-12 mx-auto rounded-full bg-gradient-to-br from-primary to-accent text-white font-display font-bold flex items-center justify-center mb-4 shadow-lg shadow-primary/20 animate-pulse-glow">
            {{ i + 1 }}
          </div>
          <h3 class="font-display font-bold mb-1.5">{{ t(`landing.howItWorks.${s.key}.title`) }}</h3>
          <p class="text-sm text-white/45">{{ t(`landing.howItWorks.${s.key}.desc`) }}</p>
        </div>
      </div>
    </section>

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

    <!-- FAQ -->
    <section id="faq" class="max-w-3xl mx-auto px-6 py-24 sm:py-32">
      <h2 v-reveal class="font-display font-bold text-3xl sm:text-4xl mb-10 text-center">{{ t("landing.faq.heading") }}</h2>
      <div class="flex flex-col gap-3">
        <details v-for="(f, i) in faq" :key="f.key" v-reveal="i * 70" class="group rounded-xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-5 open:border-cyan-400/20 transition">
          <summary class="flex items-center justify-between cursor-pointer font-semibold list-none">
            {{ t(`landing.faq.${f.key}.q`) }}
            <ChevronDownIcon class="w-5 h-5 text-white/35 group-open:rotate-180 group-open:text-cyan-300 transition-transform" />
          </summary>
          <p class="text-sm text-white/45 mt-3">{{ t(`landing.faq.${f.key}.a`) }}</p>
        </details>
      </div>
    </section>

    <!-- CTA -->
    <section class="max-w-4xl mx-auto px-6 pb-24">
      <div v-reveal class="relative overflow-hidden rounded-3xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] px-8 py-14 text-center shadow-2xl">
        <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.14),transparent_60%)] animate-pulse-glow-bg"></div>
        <h2 class="relative font-display font-bold text-3xl sm:text-4xl mb-3">{{ t("landing.cta.heading") }}</h2>
        <p class="relative text-white/50 mb-8 max-w-lg mx-auto">{{ t("landing.cta.subheading") }}</p>
        <button class="relative inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3.5 font-semibold text-white shadow-lg shadow-primary/30 hover:bg-primary-hover hover:-translate-y-0.5 transition" @click="router.push('/new')">
          {{ t("landing.hero.generateCta") }} <ArrowRightIcon class="w-5 h-5" />
        </button>
      </div>
    </section>

    </main>

    <MarketingFooter dark />
  </div>
</template>

<script setup>
import { useRouter } from "vue-router";
import {
  ArrowRightIcon, SparklesIcon, ChevronDownIcon,
  BookOpenIcon, AcademicCapIcon, MapIcon,
  RectangleStackIcon, ClipboardDocumentCheckIcon, ListBulletIcon,
  CreditCardIcon, ShieldCheckIcon, CheckCircleIcon,
} from "@heroicons/vue/24/outline";
import { useI18n } from "../composables/useI18n.js";
import { useSeoMeta } from "../composables/useSeoMeta.js";
import { vReveal } from "../composables/useScrollReveal.js";
import { organizationSchema, websiteSchema, faqPageSchema, softwareApplicationSchema } from "../seo/schema.js";
import { PRICING_PLANS } from "../constants/pricing.js";
import MarketingHeader from "../components/marketing/MarketingHeader.vue";
import MarketingFooter from "../components/marketing/MarketingFooter.vue";
import GenerationBackground from "../components/generation/GenerationBackground.vue";

const router = useRouter();
const { t } = useI18n();

// Read once at setup, not kept in sync with live resize — the particle field
// doesn't need to react to a mid-session viewport change, just start at a
// weight appropriate to mobile (perf + motion-sensitivity) vs. desktop
// (bumped from the Generation Experience's own 1.7 baseline since the hero
// can afford to be more eye-catching than an in-progress screen).
const heroIntensity = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches ? 1.1 : 2;

function scrollToHowItWorks() {
  document.getElementById("how-it-works")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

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

useSeoMeta({
  title: t("seo.landing.title"),
  description: t("seo.landing.description"),
  canonicalPath: "/",
  structuredData: [organizationSchema(), websiteSchema(), softwareApplicationSchema(PRICING_PLANS), faqPageSchema(faqSchemaItems)],
});

// Two-tone (primary/accent) instead of a different hue per card — the same
// restrained palette principle the rest of this redesign uses elsewhere,
// not six competing colors across one grid.
const features = [
  { key: "chapterSummaries", icon: BookOpenIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "coreConcepts", icon: AcademicCapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "autoQuiz", icon: ClipboardDocumentCheckIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "flashcards", icon: RectangleStackIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
  { key: "practiceTasks", icon: ListBulletIcon, tint: "bg-primary/10", color: "text-indigo-300" },
  { key: "learningPath", icon: MapIcon, tint: "bg-cyan-400/10", color: "text-cyan-300" },
];

const steps = [
  { key: "pasteTranscript" },
  { key: "aiBuilds" },
  { key: "studyYourWay" },
];

const testimonials = [
  { key: "ana", name: "Ana K.", initials: "AK" },
  { key: "marko", name: "Marko P.", initials: "MP" },
  { key: "ivana", name: "Ivana T.", initials: "IT" },
];
</script>
