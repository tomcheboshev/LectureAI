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
