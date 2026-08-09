<template>
  <div class="mb-3">
    <p class="font-mono text-xs text-primary mb-0.5">{{ t("studyPackage.chapter.chapterNumber", { n: index + 1 }) }}</p>
    <h4 class="chapter-title text-slate-900 dark:text-white">{{ title }}</h4>
  </div>
</template>

<script setup>
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  index: { type: Number, required: true },
  title: { type: String, required: true },
});
</script>
