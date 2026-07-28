<template>
  <div class="rounded-card bg-white dark:bg-surface-dark border border-slate-200 dark:border-border-dark p-5">
    <h3 class="font-display font-bold text-sm text-slate-900 dark:text-white mb-4">{{ t("dashboard.widgets.quickActions.title") }}</h3>
    <div class="flex flex-col gap-2">
      <RouterLink to="/new" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <PlusIcon class="w-4 h-4 text-primary" /> {{ t("dashboard.widgets.quickActions.newPackage") }}
      </RouterLink>
      <RouterLink v-if="lastPackage" :to="`/package/${lastPackage._id}`" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <ArrowRightCircleIcon class="w-4 h-4 text-secondary" /> {{ t("dashboard.widgets.quickActions.continueLast") }}
      </RouterLink>
      <RouterLink to="/trash" class="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 transition">
        <TrashIcon class="w-4 h-4 text-slate-400" /> {{ t("dashboard.widgets.quickActions.browseTrash") }}
      </RouterLink>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { PlusIcon, ArrowRightCircleIcon, TrashIcon } from "@heroicons/vue/24/outline";
import { useI18n } from "../../composables/useI18n.js";

const props = defineProps({ packages: { type: Array, default: () => [] } });
const { t } = useI18n();

// `packages` arrives already sorted by createdAt desc (GET /api/packages'
// default sort, see server/CLAUDE.md) — the first entry is simply the most
// recent, no separate "last opened" tracking needed or available.
const lastPackage = computed(() => props.packages[0] || null);
</script>
