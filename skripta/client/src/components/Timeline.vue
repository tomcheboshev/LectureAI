<template>
  <ol v-if="events?.length" class="timeline rich-content-block">
    <li v-for="(e, i) in events" :key="i" class="timeline-item">
      <span class="timeline-dot"></span>
      <span class="timeline-period">{{ e.period }}</span>
      <p class="timeline-title">{{ e.title }}</p>
      <p class="timeline-desc" v-html="renderLatexText(e.description)"></p>
    </li>
  </ol>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  events: { type: Array, default: () => [] },
});
</script>
