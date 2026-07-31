<template>
  <div class="relative h-12 overflow-hidden">
    <Transition name="fact-fade" mode="out-in">
      <p :key="index" class="absolute inset-0 flex items-center gap-2.5 text-sm text-white/60">
        <SparklesIcon class="w-4 h-4 text-cyan-300/70 shrink-0" />
        <span>{{ facts[index] }}</span>
      </p>
    </Transition>
  </div>
</template>

<script setup>
// Pure flavor content while the user waits — explicitly NOT a progress
// claim about this specific generation, just rotating study tips, so there's
// no honesty concern with these being on a timer (unlike the stage
// checklist / activity feed, which are both real-data-driven).
import { ref, onMounted, onUnmounted } from "vue";
import { SparklesIcon } from "@heroicons/vue/24/outline";
import { useI18n } from "../../composables/useI18n.js";

const { t } = useI18n();
const facts = t("studyPackage.generation.funFacts");

const index = ref(0);
let timer = null;
onMounted(() => {
  timer = setInterval(() => {
    index.value = (index.value + 1) % facts.length;
  }, 5500);
});
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.fact-fade-enter-active,
.fact-fade-leave-active {
  transition: opacity 0.5s ease, transform 0.5s ease;
}
.fact-fade-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.fact-fade-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
