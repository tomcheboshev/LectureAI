<template>
  <div class="flex flex-wrap items-end justify-between gap-4 mb-8">
    <div>
      <h1 class="font-display font-extrabold text-2xl sm:text-display-lg text-slate-900 dark:text-white">{{ title }}</h1>
      <p v-if="subtitle" class="text-slate-500 dark:text-slate-400 mt-1">{{ subtitle }}</p>
    </div>
    <div v-if="$slots.actions" class="flex items-center gap-3 shrink-0">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup>
defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: "" },
});
</script>
