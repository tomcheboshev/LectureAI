<template>
  <div v-if="text" class="chapter-field rich-content-block">
    <span class="subfield-label">{{ label }}</span>
    <p class="chapter-field-body" :class="{ italic: variant === 'analogy' }" v-html="renderLatexText(text)"></p>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  label: { type: String, required: true },
  text: { type: String, default: "" },
  variant: {
    type: String,
    default: "default",
    validator: (v) => ["default", "analogy"].includes(v),
  },
});
</script>
