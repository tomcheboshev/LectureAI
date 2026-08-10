<template>
  <ol v-if="steps?.length" class="numbered-steps rich-content-block">
    <li v-for="(s, i) in steps" :key="i" class="numbered-steps-item">
      <span class="numbered-steps-badge">{{ i + 1 }}</span>
      <span class="numbered-steps-text" v-html="renderLatexText(stripLeadingOrdinal(s))"></span>
    </li>
  </ol>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";
import { stripLeadingOrdinal } from "../composables/useMarkdown.js";

defineProps({
  steps: { type: Array, default: () => [] },
});
</script>
