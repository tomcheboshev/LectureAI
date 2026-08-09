<template>
  <div class="callout" :class="`callout-${variant}`">
    <component v-if="icon" :is="icon" class="callout-icon" aria-hidden="true" />
    <div class="callout-body">
      <span class="callout-label">{{ title }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup>
// icon is optional and, as of the Study Notes redesign, deliberately
// omitted by every chapter-body caller (StudyPackagePage.vue's Summary
// tab) — the accent-bar + label is the whole signal there, matching the
// convention useMarkdown.js's fenced callouts already used. Callers
// outside the chapter body (Concepts/Notes/Learning Path tabs,
// CodeExample.vue) may still pass a real @heroicons/vue icon component;
// never an emoji.
defineProps({
  variant: {
    type: String,
    required: true,
    validator: (v) => ["definition", "concept", "example", "mistake", "warning", "tip", "exam", "info"].includes(v),
  },
  icon: { type: [Object, Function], required: false, default: null },
  title: { type: String, required: true },
});
</script>
