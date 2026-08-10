<template>
  <nav v-if="sections.length" class="chapter-toc">
    <p class="chapter-toc-label">{{ t("studyPackage.chapter.onThisPage") }}</p>
    <a
      v-for="s in sections"
      :key="s.id"
      :href="`#${s.id}`"
      class="chapter-toc-link"
      :class="{ 'chapter-toc-link-active': activeId === s.id }"
      @click.prevent="scrollTo(s.id)"
    >
      {{ s.label }}
    </a>
  </nav>
</template>

<script setup>
import { computed } from "vue";
import { useI18n } from "../composables/useI18n.js";
import { useScrollSpy } from "../composables/useScrollSpy.js";

const props = defineProps({
  sections: { type: Array, default: () => [] },
});

const { t } = useI18n();
const ids = computed(() => props.sections.map((s) => s.id));
const { activeId } = useScrollSpy(ids);

function scrollTo(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}
</script>
