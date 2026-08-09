<template>
  <div v-if="text" class="callout callout-example">
    <div class="callout-body">
      <span class="callout-label">Example</span>
      <p v-html="renderLatexText(text)"></p>
    </div>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  text: { type: String, default: "" },
});
</script>
