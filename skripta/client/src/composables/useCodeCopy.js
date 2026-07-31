import { useToastStore } from "../stores/toast.js";
import { useI18n } from "./useI18n.js";

// Delegated click handler for the .code-copy-btn markup useMarkdown.js's
// renderMarkdown() emits as a raw HTML string (rendered via v-html) — a
// declarative @click on the button itself is impossible since it was never
// compiled by Vue, so this listens on the nearest real Vue-rendered
// ancestor instead and matches by class, the standard trick for handling
// clicks inside dynamically-inserted HTML.
export function useCodeCopy() {
  const toast = useToastStore();
  const { t } = useI18n();

  async function onCodeBlockClick(event) {
    const btn = event.target.closest(".code-copy-btn");
    if (!btn) return;
    const code = btn.closest(".code-block")?.querySelector("code")?.innerText;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      const original = btn.textContent;
      btn.textContent = t("studyPackage.codeExample.copied");
      setTimeout(() => {
        btn.textContent = original;
      }, 1500);
    } catch {
      toast.error(t("toasts.copyFailed"));
    }
  }

  return { onCodeBlockClick };
}
