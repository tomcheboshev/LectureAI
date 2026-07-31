<template>
  <div ref="scrollRef" class="h-full overflow-y-auto font-mono text-[13px] leading-relaxed pr-1 scroll-smooth">
    <TransitionGroup name="feed-line" tag="div" class="flex flex-col gap-1.5">
      <div v-for="event in events" :key="event.id" class="flex items-start gap-2 text-cyan-100/80">
        <span class="text-cyan-400/50 shrink-0">›</span>
        <span class="min-w-0 break-words">{{ event.text }}</span>
      </div>
    </TransitionGroup>
    <span class="inline-block w-2 h-3.5 bg-cyan-300/70 animate-caret-blink ml-4 mt-1"></span>
  </div>
</template>

<script setup>
// A real event log (see useGenerationTimeline.js) rendered like a live
// console — every line is backed by an actual status transition or a real
// progressDetail message from the backend, never a scripted/fake sequence.
import { ref, watch, nextTick } from "vue";

const props = defineProps({
  events: { type: Array, required: true },
});

const scrollRef = ref(null);

watch(
  () => props.events.length,
  async () => {
    await nextTick();
    const el = scrollRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  }
);
</script>

<style scoped>
.feed-line-enter-active {
  transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.35s ease;
}
.feed-line-enter-from {
  transform: translateY(6px);
  opacity: 0;
}

@keyframes caret-blink {
  0%, 45% { opacity: 1; }
  50%, 100% { opacity: 0; }
}
.animate-caret-blink { animation: caret-blink 1s step-end infinite; }
</style>
