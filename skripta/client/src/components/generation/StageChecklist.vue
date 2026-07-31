<template>
  <ol class="flex flex-col gap-1">
    <li
      v-for="(stage, i) in decoratedStages"
      :key="stage.id"
      class="relative flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors duration-500"
      :class="stage.done ? 'bg-white/[0.04]' : stage.active ? 'bg-white/[0.06]' : ''"
    >
      <span class="relative flex items-center justify-center w-6 h-6 rounded-full shrink-0 mt-0.5 transition-all duration-500" :class="badgeClass(stage)">
        <Transition name="check-pop" mode="out-in">
          <CheckIcon v-if="stage.done" key="done" class="w-3.5 h-3.5" />
          <span v-else-if="stage.active" key="active" class="w-2 h-2 rounded-full bg-cyan-300 animate-pulse-dot"></span>
          <span v-else key="pending" class="w-1.5 h-1.5 rounded-full bg-white/20"></span>
        </Transition>
        <span v-if="stage.active" class="absolute inset-0 rounded-full ring-2 ring-cyan-400/40 animate-ping-slow"></span>
      </span>
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium transition-colors duration-500" :class="stage.done || stage.active ? 'text-white' : 'text-white/35'">
          {{ stage.title }}
        </p>
        <Transition name="detail-fade" mode="out-in">
          <p v-if="stage.active" key="live" class="text-xs text-cyan-200/70 mt-0.5 truncate">{{ activityFor(stage) }}</p>
          <p v-else-if="stage.done" key="done" class="text-xs text-white/30 mt-0.5">{{ stage.detail }}</p>
        </Transition>
      </div>
      <span v-if="i < decoratedStages.length - 1" class="absolute left-6 top-9 w-px h-[calc(100%-0.75rem)] transition-colors duration-700" :class="stage.done ? 'bg-cyan-400/30' : 'bg-white/10'"></span>
    </li>
  </ol>
</template>

<script setup>
import { computed } from "vue";
import { CheckIcon } from "@heroicons/vue/24/solid";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({
  stages: { type: Array, required: true }, // [{ id, done }]
  activeStageId: { type: String, default: null },
  currentActivity: { type: String, default: null }, // real progressDetail text, if any
});

const { t } = useI18n();

// Each stage's real checkpoint (`title`) plus what genuinely happens around
// it (`detail`) — the detail is shown once the stage is DONE (a truthful
// summary of real work), while the stage is ACTIVE the real live activity
// text (if any) takes its place instead of a static caption.
const decoratedStages = computed(() =>
  props.stages.map((s) => ({
    ...s,
    active: s.id === props.activeStageId && !s.done,
    title: t(`studyPackage.generation.stages.${s.id}.title`),
    detail: t(`studyPackage.generation.stages.${s.id}.detail`),
  }))
);

function activityFor(stage) {
  return props.currentActivity || t(`studyPackage.generation.fallbackActivity.${stage.id}`) || "";
}

function badgeClass(stage) {
  if (stage.done) return "bg-cyan-400/20 text-cyan-300";
  if (stage.active) return "bg-white/10 text-cyan-300";
  return "bg-white/5 text-white/20";
}
</script>

<style scoped>
.check-pop-enter-active {
  transition: transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.25s ease;
}
.check-pop-enter-from {
  transform: scale(0.3);
  opacity: 0;
}
.detail-fade-enter-active,
.detail-fade-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.detail-fade-enter-from {
  opacity: 0;
  transform: translateY(2px);
}
.detail-fade-leave-to {
  opacity: 0;
}

@keyframes pulse-dot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}
.animate-pulse-dot { animation: pulse-dot 1.4s ease-in-out infinite; }

@keyframes ping-slow {
  0% { transform: scale(1); opacity: 0.6; }
  100% { transform: scale(1.8); opacity: 0; }
}
.animate-ping-slow { animation: ping-slow 1.8s ease-out infinite; }
</style>
