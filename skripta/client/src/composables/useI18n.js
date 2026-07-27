import { computed } from "vue";
import en from "../locales/en.js";

// English-only, deliberately: LectureAI shipped with an English/Macedonian
// switcher (stores/locale.js + a Settings toggle), removed in favor of a
// single always-English UI. `lang` is kept as a computed (not a plain
// string) so every existing `lang.value` call site — mostly
// `toLocaleDateString(lang.value, ...)` — keeps working unchanged; this is
// the one seam a future re-introduction of another language would extend.
function resolve(dict, key) {
  return key.split(".").reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), dict);
}

function pickPlural(entry, params) {
  if (entry && typeof entry === "object" && ("one" in entry || "other" in entry)) {
    const n = Number(params?.count);
    return Number.isFinite(n) && Math.abs(n) === 1 ? entry.one : entry.other;
  }
  return entry;
}

function interpolate(str, params) {
  if (!params) return str;
  return str.replace(/\{(\w+)\}/g, (match, name) => (params[name] !== undefined ? params[name] : match));
}

export function useI18n() {
  function t(key, params) {
    const entry = pickPlural(resolve(en, key), params);
    if (entry === undefined) return key;
    return typeof entry === "string" ? interpolate(entry, params) : entry;
  }

  return { t, lang: computed(() => "en") };
}
