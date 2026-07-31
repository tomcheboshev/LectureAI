<template>
  <div class="flex flex-col gap-6">
    <!-- Progress header -->
    <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-6">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 class="font-display font-bold text-lg text-slate-900 dark:text-white">{{ t("studyPackage.tabs.path") }}</h3>
          <p class="text-sm text-slate-500 dark:text-slate-400 mt-0.5">{{ t("studyPackage.learningPath.subtitle") }}</p>
        </div>
        <div class="flex items-center gap-4 shrink-0">
          <div class="flex items-center gap-1.5 font-mono text-sm font-semibold text-primary">
            <BoltIcon class="w-4 h-4" /> {{ t("studyPackage.learningPath.xpShort", { xp: progress.xp.value }) }}
          </div>
          <div class="flex gap-1.5">
            <span
              v-for="b in progress.badges.value"
              :key="b.id"
              class="w-8 h-8 rounded-full flex items-center justify-center border-2 transition"
              :class="b.earned ? 'border-warning bg-warning/10 text-warning' : 'border-slate-200 dark:border-border-dark text-slate-300 dark:text-slate-600'"
              :title="`${t(`studyPackage.learningPath.badges.${b.id}`)} — ${t(`studyPackage.learningPath.badges.${b.id}Desc`)}`"
            >
              <TrophyIcon class="w-4 h-4" />
            </span>
          </div>
        </div>
      </div>
      <div class="h-2 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden">
        <div class="h-full rounded-full bg-gradient-to-r from-primary to-secondary transition-all duration-500" :style="{ width: progress.progressPct.value + '%' }"></div>
      </div>
      <p class="text-xs font-mono text-slate-400 mt-2">{{ t("studyPackage.learningPath.progress", { done: progress.doneCount.value, total: chapters.length }) }}</p>
    </div>

    <!-- Learning objectives -->
    <InfoCard v-if="objectives?.length" variant="concept" :icon="FlagIcon" :title="t('studyPackage.path.objectives')">
      <ul class="list-disc list-inside space-y-1">
        <li v-for="o in objectives" :key="o" v-html="renderLatexText(o)"></li>
      </ul>
    </InfoCard>

    <!-- Prerequisites -->
    <InfoCard v-if="prerequisites?.length" variant="info" :icon="ClipboardDocumentListIcon" :title="t('studyPackage.learningPath.before')">
      <ul class="list-disc list-inside space-y-1">
        <li v-for="p in prerequisites" :key="p" v-html="renderLatexText(p)"></li>
      </ul>
    </InfoCard>

    <!-- Level map -->
    <div class="relative flex flex-col gap-4 pl-9 before:content-[''] before:absolute before:left-[15px] before:top-3 before:bottom-3 before:w-0.5 before:bg-slate-200 dark:before:bg-border-dark">
      <div v-for="(c, i) in chapters" :key="i" class="relative">
        <span
          class="absolute -left-9 top-0 w-8 h-8 rounded-full flex items-center justify-center font-mono text-xs font-bold border-2 transition-colors"
          :class="nodeBadgeClass(i)"
        >
          <CheckIcon v-if="progress.isCompleted(i)" class="w-4 h-4" />
          <LockClosedIcon v-else-if="!progress.isUnlocked(i)" class="w-3.5 h-3.5" />
          <span v-else>{{ i + 1 }}</span>
        </span>

        <div
          class="rounded-2xl border p-5 transition"
          :class="progress.isUnlocked(i) ? 'border-slate-200 dark:border-border-dark' : 'border-slate-100 dark:border-white/5 opacity-60'"
        >
          <div class="flex items-center justify-between gap-3 mb-1.5">
            <p class="font-mono text-[11px] tracking-widest text-slate-400 uppercase">{{ t("studyPackage.learningPath.level", { n: i + 1 }) }}</p>
            <span v-if="progress.isCompleted(i)" class="badge badge-success">{{ t("studyPackage.learningPath.completed") }}</span>
            <span v-else-if="!progress.isUnlocked(i)" class="badge">{{ t("studyPackage.learningPath.locked") }}</span>
            <span v-else class="badge badge-primary">{{ t("studyPackage.learningPath.current") }}</span>
          </div>
          <h4 class="font-display font-bold text-base text-slate-900 dark:text-white mb-1.5">{{ c.topic_title }}</h4>
          <p v-if="progress.isUnlocked(i) && c.key_idea" class="text-sm text-slate-500 dark:text-slate-400 mb-3 leading-relaxed" v-html="renderLatexText(c.key_idea)"></p>
          <p v-else-if="!progress.isUnlocked(i)" class="text-sm text-slate-400 mb-3">{{ t("studyPackage.learningPath.lockedHint", { n: i }) }}</p>

          <div v-if="progress.isUnlocked(i)" class="flex flex-wrap gap-2">
            <button
              class="inline-flex items-center gap-1 rounded-lg border-2 border-slate-200 dark:border-border-dark px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-primary hover:text-primary transition"
              @click="$emit('view-summary', i)"
            >
              {{ t("studyPackage.learningPath.viewChapter") }} →
            </button>
            <button
              v-if="!progress.isCompleted(i)"
              class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover transition"
              @click="markComplete(i)"
            >
              <CheckIcon class="w-3.5 h-3.5" /> {{ t("studyPackage.learningPath.markComplete") }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Path-complete celebration + recommended next steps -->
    <div v-if="progress.isPathComplete.value" class="rounded-2xl border-2 border-success/40 bg-success/5 p-6 text-center">
      <TrophyIcon class="w-8 h-8 text-warning mx-auto mb-2" />
      <h3 class="font-display font-bold text-lg text-slate-900 dark:text-white mb-1">{{ t("studyPackage.learningPath.allDoneTitle") }}</h3>
      <p class="text-sm text-slate-500 dark:text-slate-400 mb-4">{{ t("studyPackage.learningPath.allDoneBody") }}</p>
      <div v-if="nextSteps?.length" class="text-left max-w-md mx-auto">
        <p class="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">{{ t("studyPackage.learningPath.whatsNext") }}</p>
        <ul class="list-disc list-inside space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
          <li v-for="n in nextSteps" :key="n" v-html="renderLatexText(n)"></li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { BoltIcon, TrophyIcon, CheckIcon, LockClosedIcon, FlagIcon, ClipboardDocumentListIcon } from "@heroicons/vue/24/outline";
import { useI18n } from "../composables/useI18n.js";
import { renderLatexText } from "../composables/useLatex.js";
import { useLearningPathProgress } from "../composables/useLearningPathProgress.js";
import { fireConfetti } from "../composables/useConfetti.js";
import { useToastStore } from "../stores/toast.js";
import InfoCard from "./ui/InfoCard.vue";

const props = defineProps({
  packageId: { type: String, required: true },
  chapters: { type: Array, default: () => [] },
  objectives: { type: Array, default: () => [] },
  prerequisites: { type: Array, default: () => [] },
  nextSteps: { type: Array, default: () => [] },
});
defineEmits(["view-summary"]);

const { t } = useI18n();
const toast = useToastStore();
const totalLevels = computed(() => props.chapters.length);
const progress = useLearningPathProgress(props.packageId, totalLevels);

function nodeBadgeClass(i) {
  if (progress.isCompleted(i)) return "border-success bg-success text-white";
  if (!progress.isUnlocked(i)) return "border-slate-200 dark:border-border-dark bg-slate-50 dark:bg-white/5 text-slate-300 dark:text-slate-600";
  return "border-primary bg-primary/10 text-primary";
}

function markComplete(i) {
  if (!progress.complete(i)) return;
  fireConfetti(progress.isPathComplete.value ? 160 : 70);
  // The path-complete state already gets its own dedicated celebration
  // block in the template (trophy + next-steps) — this toast is for every
  // level *before* the last one, so completing intermediate levels still
  // feels celebrated instead of only the very last one.
  if (!progress.isPathComplete.value) {
    toast.success(
      `${t("studyPackage.learningPath.levelCompleteTitle", { n: i + 1 })} ${t("studyPackage.learningPath.levelCompleteBody", { xp: progress.xpPerLevel })}`
    );
  }
}
</script>
