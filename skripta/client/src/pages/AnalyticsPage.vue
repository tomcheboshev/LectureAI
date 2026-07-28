<template>
  <div class="max-w-6xl mx-auto px-4 sm:px-6 py-8">
    <PageHeader :title="t('analytics.title')" :subtitle="t('analytics.subtitle')" />

    <div v-if="loading" class="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
      <div v-for="i in 4" :key="i" class="rounded-2xl border border-slate-200 dark:border-border-dark p-5 h-24">
        <div class="skeleton h-4 w-1/2 rounded mb-3"></div>
        <div class="skeleton h-6 w-1/3 rounded"></div>
      </div>
    </div>

    <div v-else-if="error" class="rounded-2xl border border-danger/30 bg-danger/5 text-danger p-6">{{ error }}</div>

    <EmptyState
      v-else-if="isEmpty"
      :icon="ChartBarIcon"
      :title="t('analytics.empty.title')"
      :description="t('analytics.empty.description')"
    />

    <template v-else-if="data">
      <!-- Streak -->
      <div class="flex flex-wrap items-center gap-4 mb-6 rounded-2xl border border-slate-200 dark:border-border-dark p-5">
        <div class="flex items-center gap-3">
          <span class="flex items-center justify-center w-12 h-12 rounded-xl bg-warning/10 text-warning shrink-0">
            <FireIcon class="w-6 h-6" />
          </span>
          <div>
            <p class="text-2xl font-display font-bold text-slate-900 dark:text-white leading-tight">
              {{ t("analytics.streak.days", { count: data.streak.current }) }}
            </p>
            <p class="text-xs text-slate-500 dark:text-slate-400">{{ t("analytics.streak.current") }}</p>
          </div>
        </div>
        <div class="h-10 w-px bg-slate-200 dark:bg-border-dark hidden sm:block"></div>
        <div>
          <p class="text-lg font-display font-bold text-slate-700 dark:text-slate-200 leading-tight">
            {{ t("analytics.streak.days", { count: data.streak.longest }) }}
          </p>
          <p class="text-xs text-slate-500 dark:text-slate-400">{{ t("analytics.streak.longest") }}</p>
        </div>
      </div>

      <!-- Stats -->
      <div class="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mb-6">
        <StatsCard :icon="RectangleStackIcon" :value="data.studyPackages" :label="t('analytics.stats.studyPackages')" tint="bg-primary/10" icon-color="text-primary" />
        <StatsCard :icon="QuestionMarkCircleIcon" :value="data.quiz.totalAttempts" :label="t('analytics.stats.quizAttempts')" tint="bg-accent/10" icon-color="text-accent" />
        <StatsCard :icon="ChartBarIcon" :value="`${data.quiz.averageScorePct}%`" :label="t('analytics.stats.avgScore')" tint="bg-success/10" icon-color="text-success" />
        <StatsCard :icon="Squares2X2Icon" :value="data.flashcards.totalReviewed" :label="t('analytics.stats.flashcardsReviewed')" tint="bg-secondary/10" icon-color="text-secondary" />
        <StatsCard :icon="CheckCircleIcon" :value="`${data.flashcards.masteryPct}%`" :label="t('analytics.stats.mastery')" tint="bg-warning/10" icon-color="text-warning" />
      </div>

      <!-- Activity strip -->
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5 mb-6">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.activity.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-3">{{ t("analytics.explanations.activity") }}</p>
        <div class="flex flex-wrap gap-1">
          <span
            v-for="day in activityDays"
            :key="day.date"
            class="w-3 h-3 rounded-sm"
            :class="activityColor(day.count)"
            :title="t('analytics.activity.tooltip', { date: day.date, count: day.count })"
          ></span>
        </div>
      </div>

      <!-- Activity trend chart -->
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5 mb-6">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.activityTrend.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-4">{{ t("analytics.explanations.activityTrend") }}</p>
        <ChartCanvas v-if="activityTrendData" type="line" :data="activityTrendData" :options="trendChartOptions" />
      </div>

      <!-- AI usage -->
      <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-5">
        <h3 class="font-display font-bold mb-1">{{ t("analytics.aiUsage.title") }}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 mb-3">{{ t("analytics.explanations.aiUsage") }}</p>
        <div class="grid sm:grid-cols-3 gap-4 mb-2">
          <div>
            <p class="text-xs text-slate-500 dark:text-slate-400">{{ t("analytics.aiUsage.totalCalls") }}</p>
            <p class="text-lg font-display font-bold text-slate-900 dark:text-white">{{ data.aiUsage.totalCalls }}</p>
          </div>
          <div>
            <p class="text-xs text-slate-500 dark:text-slate-400">{{ t("analytics.aiUsage.totalTokens") }}</p>
            <p class="text-lg font-display font-bold text-slate-900 dark:text-white">{{ data.aiUsage.totalTokens.toLocaleString() }}</p>
          </div>
          <div>
            <p class="text-xs text-slate-500 dark:text-slate-400">{{ t("analytics.aiUsage.estimatedCost") }}</p>
            <p class="text-lg font-display font-bold text-slate-900 dark:text-white">${{ data.aiUsage.estimatedCostUsd.toFixed(4) }}</p>
          </div>
        </div>
        <p class="text-[11px] text-slate-400 mb-4">{{ t("analytics.aiUsage.disclaimer") }}</p>
        <ChartCanvas v-if="aiUsageByKindData" type="bar" :data="aiUsageByKindData" :options="byKindChartOptions" :height="200" />
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from "vue";
import {
  FireIcon,
  RectangleStackIcon,
  QuestionMarkCircleIcon,
  Squares2X2Icon,
  CheckCircleIcon,
  ChartBarIcon,
} from "@heroicons/vue/24/outline";
import { api } from "../services/api.js";
import { useI18n } from "../composables/useI18n.js";
import StatsCard from "../components/StatsCard.vue";
import EmptyState from "../components/ui/EmptyState.vue";
import ChartCanvas from "../components/admin/ChartCanvas.vue";
import PageHeader from "../components/ui/PageHeader.vue";

const { t } = useI18n();
const loading = ref(true);
const error = ref("");
const data = ref(null);

const isEmpty = computed(
  () =>
    data.value &&
    data.value.studyPackages === 0 &&
    data.value.quiz.totalAttempts === 0 &&
    data.value.flashcards.totalReviewed === 0 &&
    data.value.streak.current === 0
);

// Renders a fixed 90-day window ending today, filling in zero-activity days
// that have no DailyActivity document at all, so the strip is always a
// complete rectangle rather than only showing days with data.
const activityDays = computed(() => {
  if (!data.value) return [];
  const byDate = new Map(data.value.activity.map((d) => [d.date, d]));
  const days = [];
  const today = new Date();
  for (let i = 89; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    const entry = byDate.get(date);
    const count = entry ? entry.quizAttempts + entry.flashcardReviews + entry.packagesGenerated : 0;
    days.push({ date, count });
  }
  return days;
});

function activityColor(count) {
  if (count === 0) return "bg-slate-200 dark:bg-white/10";
  if (count <= 2) return "bg-primary/30";
  if (count <= 5) return "bg-primary/60";
  return "bg-primary";
}

// Same 90-day window as the heatmap above, but broken out per metric so the
// trend's actual shape (which activity is driving a streak) is visible —
// the heatmap only encodes total density per day, not composition.
const trendChartOptions = {
  scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { ticks: { maxTicksLimit: 10 } } },
};
const activityTrendData = computed(() => {
  if (!activityDays.value.length) return null;
  const labels = activityDays.value.map((d) => d.date);
  const series = (key) => data.value.activity.reduce((acc, d) => ({ ...acc, [d.date]: d[key] }), {});
  const quiz = series("quizAttempts");
  const flashcards = series("flashcardReviews");
  const packages = series("packagesGenerated");
  return {
    labels,
    datasets: [
      { label: t("analytics.activityTrend.quizAttempts"), data: labels.map((d) => quiz[d] || 0), borderColor: "#06b6d4", backgroundColor: "rgba(6,182,212,0.1)", tension: 0.3 },
      { label: t("analytics.activityTrend.flashcardReviews"), data: labels.map((d) => flashcards[d] || 0), borderColor: "#7c3aed", backgroundColor: "rgba(124,58,237,0.1)", tension: 0.3 },
      { label: t("analytics.activityTrend.packagesGenerated"), data: labels.map((d) => packages[d] || 0), borderColor: "#4f46e5", backgroundColor: "rgba(79,70,229,0.1)", tension: 0.3 },
    ],
  };
});

const AI_KIND_COLORS = {
  generate: "#4f46e5",       // --color-primary
  generate_chunk: "#7c3aed", // --color-secondary
  generate_synthesis: "#06b6d4", // --color-accent
  regenerate: "#a5b4fc",     // primary, lightened
  explain: "#22c55e",        // --color-success
  image_extract: "#f59e0b",  // --color-warning
};
const byKindChartOptions = {
  plugins: { legend: { display: false } },
  scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
};
const aiUsageByKindData = computed(() => {
  const byKind = data.value?.aiUsage?.byKind;
  if (!byKind || !Object.keys(byKind).length) return null;
  const kinds = Object.keys(byKind);
  return {
    labels: kinds.map((k) => t(`analytics.aiUsage.kind.${k}`)),
    datasets: [{ label: t("analytics.aiUsage.totalCalls"), data: kinds.map((k) => byKind[k].calls), backgroundColor: kinds.map((k) => AI_KIND_COLORS[k] || "#94a3b8") }],
  };
});

onMounted(async () => {
  try {
    data.value = await api.getAnalytics();
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
});
</script>
