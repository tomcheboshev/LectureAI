<template>
  <div v-if="svg" class="mermaid-diagram overflow-x-auto rounded-xl bg-white dark:bg-white/5 border border-slate-200 dark:border-border-dark p-4 my-2" v-html="svg"></div>
  <p v-else-if="error" class="text-xs font-mono text-danger dark:text-red-300 bg-danger/10 dark:bg-danger/15 border border-danger/20 dark:border-danger/25 rounded-lg p-3 my-2 whitespace-pre-wrap">{{ code }}</p>
  <div v-else class="skeleton h-24 rounded-xl my-2"></div>
</template>

<script setup>
import { ref, watch } from "vue";
import { renderMermaidToSvg } from "../composables/useMermaid.js";
import { useThemeStore } from "../stores/theme.js";

const props = defineProps({ code: { type: String, required: true } });
const theme = useThemeStore();
const svg = ref("");
const error = ref(false);

async function render() {
  svg.value = "";
  error.value = false;
  try {
    svg.value = await renderMermaidToSvg(props.code, theme.dark);
  } catch (e) {
    console.error("Mermaid render failed:", e);
    error.value = true;
  }
}

// Re-renders on either the diagram's own code changing OR the user
// toggling dark/light mode — a diagram already on screen must pick up the
// new Mermaid theme immediately, not just diagrams rendered after the
// toggle.
watch([() => props.code, () => theme.dark], render, { immediate: true });
</script>
