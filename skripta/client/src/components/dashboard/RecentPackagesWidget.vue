<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-4">{{ t("dashboard.widgets.recentPackages.title") }}</h3>
    <p v-if="!recent.length" class="text-sm text-slate-400">{{ t("dashboard.widgets.recentPackages.empty") }}</p>
    <ul v-else class="flex flex-col gap-1">
      <li v-for="p in recent" :key="p._id">
        <RouterLink :to="`/package/${p._id}`" class="flex items-center gap-2.5 rounded-lg px-3 py-2 -mx-3 hover:bg-slate-50 dark:hover:bg-white/5 transition">
          <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="p.status === 'failed' ? 'bg-danger' : p.status && p.status !== 'completed' ? 'bg-primary animate-pulse' : 'bg-success'"></span>
          <span class="text-sm text-slate-700 dark:text-slate-200 truncate">{{ p.metadata?.video_title || "Untitled lecture" }}</span>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({ packages: { type: Array, default: () => [] } });
const { t } = useI18n();
const recent = computed(() => props.packages.slice(0, 5));
</script>
