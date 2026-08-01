<template>
  <footer class="border-t py-10" :class="dark ? 'border-white/10' : 'border-slate-200 dark:border-border-dark'">
    <div class="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm" :class="dark ? 'text-white/40' : 'text-slate-500 dark:text-slate-400'">
      <div class="flex items-center gap-2">
        <span class="flex items-center justify-center w-6 h-6 rounded-md bg-gradient-to-br from-primary to-accent text-white font-display font-bold text-xs">L</span>
        <span class="font-display font-semibold" :class="dark ? 'text-white/70' : 'text-slate-700 dark:text-slate-200'">LectureAI</span>
      </div>
      <nav :aria-label="t('marketing.nav.footerLabel')" class="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <RouterLink to="/features" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.features") }}</RouterLink>
        <RouterLink to="/pricing" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.pricing") }}</RouterLink>
        <RouterLink to="/blog" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.blog") }}</RouterLink>
        <RouterLink to="/faq" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.faq") }}</RouterLink>
        <RouterLink to="/about" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.about") }}</RouterLink>
        <RouterLink to="/contact" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.contactUs") }}</RouterLink>
        <RouterLink to="/privacy" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.privacy") }}</RouterLink>
        <RouterLink to="/terms" class="transition" :class="dark ? 'hover:text-cyan-300' : 'hover:text-primary'">{{ t("marketing.nav.terms") }}</RouterLink>
      </nav>
      <p>{{ t("landing.footer.tagline") }}</p>
    </div>
  </footer>
</template>

<script setup>
import { RouterLink } from "vue-router";
import { useI18n } from "../../composables/useI18n.js";

// See MarketingHeader.vue's `dark` prop comment — same opt-in fixed-color
// variant, used only by LandingPage.vue.
defineProps({
  dark: { type: Boolean, default: false },
});

const { t } = useI18n();
</script>
