<template>
  <Transition name="experience-fade" appear>
    <div
      class="relative overflow-hidden rounded-3xl bg-[#05070f] text-white ring-1 ring-black/5 dark:ring-white/10 shadow-2xl min-h-[80vh]"
      role="status"
      :aria-label="ariaLabel"
    >
      <GenerationBackground :progress="progress" />
      <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,#05070f_78%)]"></div>

      <!-- Completion flash sweep -->
      <Transition name="flash-sweep">
        <div v-if="flashing" class="pointer-events-none absolute inset-0 bg-gradient-radial from-cyan-300/25 via-transparent to-transparent"></div>
      </Transition>

      <div class="relative z-10 flex flex-col items-center px-4 sm:px-6 py-10 sm:py-14">
        <!-- Brand mark -->
        <div class="w-full max-w-5xl flex items-center justify-between mb-6 sm:mb-10">
          <span class="font-display font-bold text-sm tracking-wide text-white/50">LectureAI</span>
          <RouterLink to="/dashboard" class="text-xs text-white/35 hover:text-white/70 transition">{{ t("studyPackage.generation.continueInBackground") }}</RouterLink>
        </div>

        <!-- Core + title -->
        <div class="w-40 h-40 sm:w-52 sm:h-52 shrink-0 animate-fade-up">
          <AiCore :progress="progress" :state="status" />
        </div>

        <div class="mt-4 sm:mt-6 text-center max-w-xl animate-fade-up" style="animation-delay: 0.1s">
          <h1 class="font-display font-black text-2xl sm:text-4xl tracking-tight">
            {{ titleText }}
          </h1>
          <p class="mt-2 text-sm sm:text-base text-white/45 truncate">{{ subtitle }}</p>
        </div>

        <div class="mt-5 sm:mt-6 w-full max-w-md animate-fade-up" style="animation-delay: 0.15s">
          <FunFactRotator />
        </div>

        <!-- Stats -->
        <div class="mt-6 sm:mt-8 w-full max-w-5xl animate-fade-up" style="animation-delay: 0.2s">
          <LiveStats
            :progress="progress"
            :formatted-elapsed="formattedElapsed"
            :formatted-remaining="formattedRemaining"
            :status="status"
            :source-count="sourceCount"
          />
        </div>

        <!-- Checklist + activity feed -->
        <div class="mt-4 sm:mt-6 w-full max-w-5xl grid lg:grid-cols-2 gap-4 sm:gap-5 animate-fade-up" style="animation-delay: 0.25s">
          <div class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-4 sm:p-5">
            <StageChecklist :stages="stages" :active-stage-id="activeStageId" :current-activity="currentActivity" />
          </div>
          <div class="rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08] p-4 sm:p-5 h-56 sm:h-64 flex flex-col">
            <p class="text-[11px] font-mono uppercase tracking-wide text-white/35 mb-2 shrink-0">{{ t("studyPackage.generation.liveActivityLabel") }}</p>
            <ActivityFeed :events="events" class="flex-1 min-h-0" />
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup>
// Deliberately NOT a fullscreen Teleport takeover — it's a contained panel
// that sits in the normal page flow, inside AppShell's usual sidebar/topbar
// chrome, the same way every other StudyPackagePage state does. Stays
// intentionally dark/glowing regardless of the app's light/dark theme (the
// AI Core's glow effect is a dark-surface aesthetic by nature, the same way
// a code block or video embed commonly stays dark on a light page) — the
// rounded border/ring is what keeps that from reading as a clash rather
// than a deliberate, bounded panel.
import { computed, watch, ref, onUnmounted } from "vue";
import { RouterLink } from "vue-router";
import { useElapsedEstimate } from "../../composables/useElapsedEstimate.js";
import { useGenerationTimeline } from "../../composables/useGenerationTimeline.js";
import { useI18n } from "../../composables/useI18n.js";
import GenerationBackground from "./GenerationBackground.vue";
import AiCore from "./AiCore.vue";
import StageChecklist from "./StageChecklist.vue";
import ActivityFeed from "./ActivityFeed.vue";
import LiveStats from "./LiveStats.vue";
import FunFactRotator from "./FunFactRotator.vue";

const props = defineProps({
  pkg: { type: Object, required: true },
});
const emit = defineEmits(["finished"]);

const { t } = useI18n();
const pkgRef = computed(() => props.pkg);
const status = computed(() => props.pkg.status);
const progress = computed(() => props.pkg.progress ?? 0);
const sourceCount = computed(() => props.pkg.sources?.length ?? 1);
const titleText = computed(() => {
  if (status.value === "completed") return t("studyPackage.generation.titleComplete");
  if (status.value === "waiting_for_ai") return t("studyPackage.generation.titleWaiting");
  return t("studyPackage.generation.title");
});
const subtitle = computed(() => {
  // A real title (already known before generation finishes) still takes
  // priority while waiting_for_ai — the reassuring message belongs in the
  // title line above, not by hiding a title the user already recognizes.
  const title = props.pkg.metadata?.video_title;
  if (title && title !== "Generating…") return title;
  if (status.value === "completed") return t("studyPackage.generation.subtitleComplete");
  if (status.value === "waiting_for_ai") return t("studyPackage.generation.subtitleWaiting");
  return t("studyPackage.generation.subtitleDefault");
});
const ariaLabel = computed(() => titleText.value);

const startedAt = computed(() => props.pkg.createdAt);
const { formattedElapsed, formattedRemaining } = useElapsedEstimate(startedAt, progress);

const { events, stages, activeStageId, currentActivity, maybePingAmbient } = useGenerationTimeline(pkgRef);
const pingTimer = setInterval(() => maybePingAmbient(Date.now() - new Date(startedAt.value || Date.now()).getTime()), 4000);
onUnmounted(() => clearInterval(pingTimer));

// Completion celebration: the AI Core plays its own glow/flash (driven by
// its `state` prop), and this component adds a brief light sweep across the
// panel — then, after that beat, tells the parent it's safe to reveal the
// real completed Study Package view underneath.
const flashing = ref(false);
watch(
  () => status.value,
  (value, prev) => {
    if (value === "completed" && prev && prev !== "completed") {
      flashing.value = true;
      setTimeout(() => (flashing.value = false), 900);
      setTimeout(() => emit("finished"), 1400);
    }
  }
);
</script>

<style scoped>
.experience-fade-enter-active {
  transition: opacity 0.5s ease, transform 0.5s ease;
}
.experience-fade-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.flash-sweep-enter-active {
  transition: opacity 0.35s ease;
}
.flash-sweep-leave-active {
  transition: opacity 0.55s ease;
}
.flash-sweep-enter-from,
.flash-sweep-leave-to {
  opacity: 0;
}

.bg-gradient-radial {
  background-image: radial-gradient(circle at center, var(--tw-gradient-stops));
}
</style>
