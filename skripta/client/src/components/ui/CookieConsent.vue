<template>
  <Transition name="fade">
    <div
      v-if="visible"
      role="region"
      :aria-label="t('cookieConsent.regionLabel')"
      class="fixed inset-x-0 bottom-0 z-[100] p-4 sm:p-5"
    >
      <div class="mx-auto max-w-3xl rounded-2xl border border-slate-200 dark:border-border-dark bg-white dark:bg-surface-dark shadow-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center gap-3 sm:gap-4">
        <p class="flex-1 text-sm text-slate-600 dark:text-slate-300">
          {{ t("cookieConsent.message") }}
          <RouterLink to="/privacy" class="font-semibold text-primary hover:underline">{{ t("cookieConsent.learnMore") }}</RouterLink>
        </p>
        <button
          type="button"
          class="shrink-0 w-full sm:w-auto px-4 py-2 rounded-xl text-sm font-semibold text-white bg-primary hover:bg-primary-hover transition"
          @click="acknowledge"
        >
          {{ t("cookieConsent.accept") }}
        </button>
      </div>
    </div>
  </Transition>
</template>

<script setup>
import { ref, onMounted } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "../../composables/useI18n.js";

// This app's only cookies today are strictly necessary (the httpOnly
// refresh-token cookie, the CSRF double-submit cookie, the OAuth state
// cookie) plus first-party localStorage for theme/locale preferences — no
// analytics or third-party tracking exists yet (see the CSP audit in
// production_tasks.md). So this is a one-time disclosure notice, not a
// granular per-category opt-in/opt-out toggle — there is currently nothing
// non-essential to opt out of. If a non-essential (analytics, etc.) cookie
// is ever added, this needs to become a real preference center instead.
const STORAGE_FLAG = "cookie-consent-acknowledged";

const { t } = useI18n();
// Starts false (never shown) so SSR/prerendering — which has no
// localStorage — bakes a clean, banner-free static page, exactly like
// stores/theme.js's SSR-default pattern; the real check only runs
// client-side in onMounted, same as that store's init().
const visible = ref(false);

onMounted(() => {
  visible.value = !localStorage.getItem(STORAGE_FLAG);
});

function acknowledge() {
  localStorage.setItem(STORAGE_FLAG, "1");
  visible.value = false;
}
</script>

<style scoped>
.fade-enter-active, .fade-leave-active { transition: opacity 0.2s ease, transform 0.2s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; transform: translateY(12px); }
</style>
