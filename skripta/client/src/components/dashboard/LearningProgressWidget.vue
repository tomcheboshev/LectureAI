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
