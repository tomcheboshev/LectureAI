<template>
  <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
    <div class="rounded-xl bg-white/[0.04] border border-white/[0.06] px-4 py-3">
      <p class="text-[11px] font-mono uppercase tracking-wide text-white/35 mb-1">{{ t("studyPackage.generation.stats.progress") }}</p>
      <p class="text-2xl font-display font-bold text-white tabular-nums">{{ animatedProgress }}<span class="text-base text-white/40">%</span></p>
    </div>
    <div class="rounded-xl bg-white/[0.04] border border-white/[0.06] px-4 py-3">
      <p class="text-[11px] font-mono uppercase tracking-wide text-white/35 mb-1">{{ t("studyPackage.generation.stats.elapsed") }}</p>
      <p class="text-2xl font-display font-bold text-white tabular-nums">{{ formattedElapsed }}</p>
    </div>
    <div class="rounded-xl bg-white/[0.04] border border-white/[0.06] px-4 py-3">
      <p class="text-[11px] font-mono uppercase tracking-wide text-white/35 mb-1">{{ t("studyPackage.generation.stats.remaining") }}</p>
      <p class="text-2xl font-display font-bold text-white tabular-nums">
        <Transition name="stat-fade" mode="out-in">
          <span :key="formattedRemaining ?? 'calc'">{{ formattedRemaining ?? "—" }}</span>
        </Transition>
      </p>
    </div>
    <div class="rounded-xl bg-white/[0.04] border border-white/[0.06] px-4 py-3">
      <p class="text-[11px] font-mono uppercase tracking-wide text-white/35 mb-1">{{ sourceCount > 1 ? t("studyPackage.generation.stats.sourcesOrStage") : stageLabel }}</p>
      <p class="text-lg font-display font-bold text-white truncate" :title="sourceCount > 1 ? filesCountLabel : stageLabel">
        {{ sourceCount > 1 ? filesCountLabel : stageLabel }}
      </p>
    </div>
  </div>
</template>

<script setup>
import { computed, toRef } from "vue";
import { useAnimatedNumber } from "../../composables/useAnimatedNumber.js";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({
  progress: { type: Number, default: 0 },
  formattedElapsed: { type: String, default: "0s" },
  formattedRemaining: { type: String, default: null },
  status: { type: String, default: "queued" },
  sourceCount: { type: Number, default: 1 },
});

const { t } = useI18n();
const progressRef = toRef(props, "progress");
const animatedProgress = useAnimatedNumber(progressRef);

const stageLabel = computed(() => t(`studyPackage.generation.stageStatusLabels.${props.status}`));
const filesCountLabel = computed(() => t("studyPackage.generation.stats.filesCount", { count: props.sourceCount }));
</script>

<style scoped>
.stat-fade-enter-active,
.stat-fade-leave-active {
  transition: opacity 0.25s ease;
}
.stat-fade-enter-from,
.stat-fade-leave-to {
  opacity: 0;
}
</style>
