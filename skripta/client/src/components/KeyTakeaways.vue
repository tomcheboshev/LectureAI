<template>
  <div v-if="points?.length" class="key-takeaways rich-content-block">
    <p class="key-takeaways-label">{{ t("studyPackage.chapter.keyTakeaways") }}</p>
    <ul class="key-takeaways-list">
      <li v-for="k in points" :key="k" v-html="renderLatexText(k)"></li>
    </ul>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  points: { type: Array, default: () => [] },
});
</script>
