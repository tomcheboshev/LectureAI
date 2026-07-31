<template>
  <div class="callout" :class="`callout-${variant}`">
    <component :is="icon" class="callout-icon" aria-hidden="true" />
    <div class="callout-body">
      <span class="callout-label">{{ title }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup>
// icon is a component (an @heroicons/vue icon), never an emoji — the whole
// Study Package surface is meant to read as a professional educational
// product, and emoji glyphs standing in for real iconography undercut that
// even where the underlying AI content itself is already emoji-free.
defineProps({
  variant: {
    type: String,
    required: true,
    validator: (v) => ["definition", "concept", "example", "mistake", "warning", "tip", "exam", "info"].includes(v),
  },
  icon: { type: [Object, Function], required: true },
  title: { type: String, required: true },
});
</script>
