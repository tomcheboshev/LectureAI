<template>
  <div class="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
    <RouterLink to="/dashboard" class="text-sm text-slate-500 dark:text-slate-400 hover:text-primary transition mb-3 inline-block">{{ t("common.back") }}</RouterLink>
    <h1 class="font-display font-extrabold text-2xl text-slate-900 dark:text-white mb-1.5">{{ t("trash.title") }}</h1>
    <p class="text-sm text-slate-500 dark:text-slate-400 mb-6">{{ t("trash.subtitle") }}</p>

    <div v-if="loading" class="flex flex-col gap-2.5">
      <div v-for="i in 3" :key="i" class="rounded-xl border border-slate-200 dark:border-border-dark p-4 h-16 skeleton"></div>
    </div>

    <div v-else-if="error" class="rounded-2xl border border-danger/30 bg-danger/5 text-danger p-6">{{ error }}</div>

    <EmptyState v-else-if="packages.length === 0" :icon="TrashIcon" :title="t('trash.emptyTitle')" :description="t('trash.emptyBody')" />

    <ul v-else class="flex flex-col gap-2.5">
      <li
        v-for="pkg in packages"
        :key="pkg._id"
        class="rounded-xl border border-slate-200 dark:border-border-dark bg-white dark:bg-surface-dark p-4 flex items-center justify-between gap-3"
      >
        <div class="min-w-0">
          <p class="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{{ pkg.metadata?.video_title || t("trash.untitled") }}</p>
          <p class="text-xs text-slate-400 mt-0.5">{{ t("trash.deletedOn", { date: formatDate(pkg.deletedAt) }) }} · {{ t("trash.purgesIn", { count: daysRemaining(pkg.deletedAt), days: daysRemaining(pkg.deletedAt) }) }}</p>
        </div>
        <button
          :disabled="restoringId === pkg._id"
          class="shrink-0 inline-flex items-center gap-1.5 rounded-lg border-2 border-slate-200 dark:border-border-dark px-3 py-1.5 text-xs font-semibold hover:border-primary hover:text-primary transition disabled:opacity-40"
          @click="doRestore(pkg._id)"
        >
          <ArrowPathIcon v-if="restoringId === pkg._id" class="w-3.5 h-3.5 animate-spin" />
          <ArrowUturnLeftIcon v-else class="w-3.5 h-3.5" />
          {{ restoringId === pkg._id ? t("trash.restoring") : t("trash.restore") }}
        </button>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { ref, onMounted } from "vue";
import { RouterLink } from "vue-router";
import { TrashIcon, ArrowUturnLeftIcon, ArrowPathIcon } from "@heroicons/vue/24/outline";
import { api } from "../services/api.js";
import { useToastStore } from "../stores/toast.js";
import { useI18n } from "../composables/useI18n.js";
import { reportApiError } from "../composables/useApiError.js";
import EmptyState from "../components/ui/EmptyState.vue";

const toast = useToastStore();
const { t, lang } = useI18n();

const packages = ref([]);
const loading = ref(true);
const error = ref("");
const restoringId = ref(null);

const RETENTION_DAYS = 30; // matches StudyPackage.deletedAt's own comment / services/packageDeletion.js

function formatDate(d) {
  return new Date(d).toLocaleDateString(lang.value, { day: "numeric", month: "short", year: "numeric" });
}
function daysRemaining(deletedAt) {
  const elapsedDays = (Date.now() - new Date(deletedAt).getTime()) / (24 * 60 * 60 * 1000);
  return Math.max(0, Math.ceil(RETENTION_DAYS - elapsedDays));
}

async function load() {
  try {
    const res = await api.listTrash();
    packages.value = res.items;
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function doRestore(id) {
  restoringId.value = id;
  try {
    await api.restorePackage(id);
    packages.value = packages.value.filter((p) => p._id !== id);
    toast.success(t("trash.restoredToast"));
  } catch (e) {
    reportApiError(e);
  } finally {
    restoringId.value = null;
  }
}

onMounted(load);
</script>
