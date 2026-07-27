import { ref, computed } from "vue";

// Deterministic (no AI, no backend) progression state for the gamified
// Learning Path tab — UX_AI_OPTIMIZATION_PLAN.md Section 3/4: "all
// progression, unlock, and completion logic is deterministic application
// code." There's no backend field for "chapter read" (a study package's
// content fields are all AI-generated, not user-progress state), so this is
// intentionally plain client-side state, persisted to localStorage per
// package — the same tier of durability as e.g. the theme/locale prefs
// already stored there, not data that needs syncing across devices.

const STORAGE_PREFIX = "lectureai:learningPath:";
const XP_PER_LEVEL = 50;

function loadCompleted(key) {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

export function useLearningPathProgress(packageId, totalLevelsRef) {
  const storageKey = STORAGE_PREFIX + packageId;
  const completed = ref(loadCompleted(storageKey));

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...completed.value]));
    } catch {
      // Private-browsing storage cap or quota exceeded — progress simply
      // won't survive a reload; not worth surfacing an error for a
      // best-effort, purely cosmetic feature.
    }
  }

  function isCompleted(index) {
    return completed.value.has(index);
  }
  // Level 0 always starts unlocked; every other level unlocks once the
  // level directly before it is complete — a simple linear chain, matching
  // "every completed section unlocks the next one" from the plan.
  function isUnlocked(index) {
    return index === 0 || completed.value.has(index - 1);
  }
  function complete(index) {
    if (completed.value.has(index) || !isUnlocked(index)) return false;
    completed.value = new Set(completed.value).add(index);
    persist();
    return true;
  }

  const doneCount = computed(() => completed.value.size);
  const totalLevels = computed(() => totalLevelsRef.value ?? 0);
  const xp = computed(() => doneCount.value * XP_PER_LEVEL);
  const progressPct = computed(() => (totalLevels.value ? Math.round((doneCount.value / totalLevels.value) * 100) : 0));
  const isPathComplete = computed(() => totalLevels.value > 0 && doneCount.value >= totalLevels.value);

  // Milestone badges — pure derived state from doneCount/totalLevels, never
  // stored separately (storing them would just be a second source of truth
  // that could drift from the completion set they're computed from).
  const badges = computed(() => [
    { id: "starter", earned: doneCount.value >= 1 },
    { id: "halfway", earned: totalLevels.value > 0 && doneCount.value >= Math.ceil(totalLevels.value / 2) },
    { id: "finisher", earned: isPathComplete.value },
  ]);

  return { isCompleted, isUnlocked, complete, doneCount, totalLevels, xp, xpPerLevel: XP_PER_LEVEL, progressPct, isPathComplete, badges };
}
