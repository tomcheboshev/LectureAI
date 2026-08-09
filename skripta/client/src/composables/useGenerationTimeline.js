import { reactive, watch, computed } from "vue";
import { useI18n } from "./useI18n.js";

// Turns the raw polled StudyPackage document into an honest progress
// timeline. This is the one place that decides what's allowed to be shown
// as "happening" — everything here is derived from real status/progress/
// progressDetail values, never a fabricated fixed sequence on a timer.
//
// Real signals available (see server/src/routes/packages.js):
// - `status`: queued -> extracting -> generating -> completed | failed.
//   The single-file/transcript path (the common case) skips "extracting"
//   entirely and jumps straight from queued(0%) to generating(35%) — that's
//   real, not a UI bug, so stage completion below is keyed off `progress`
//   thresholds first (always present) with `status` as a secondary signal,
//   rather than requiring every status to have been separately observed.
// - `progress`: 0-100, coarse steps for single-file/YouTube, a smooth
//   40->85 climb per completed source for multi-file uploads.
// - `progressDetail`: only ever populated on the multi-file path, one real
//   message per completed source (e.g. `Summarized "x.pdf" (2/5)`).
// Several checklist items intentionally check off TOGETHER at a shared real
// checkpoint (e.g. structure detection completes at the same instant
// extraction hands off to generation) rather than each pretending to have
// its own independently-observed completion time we don't actually have.

const STAGE_DEFS = [
  { id: "received", isDone: (p) => Boolean(p) },
  { id: "extracting", isDone: (p) => (p.progress ?? 0) >= 35 || ["generating", "completed"].includes(p.status) },
  { id: "generating", isDone: (p) => (p.progress ?? 0) >= 85 || p.status === "completed" },
  { id: "finalizing", isDone: (p) => p.status === "completed" },
];

const AMBIENT_PING_INTERVAL_MS = 20000;

export function useGenerationTimeline(pkgRef) {
  const { t } = useI18n();
  const STATUS_EVENT_TEXT = {
    queued: t("studyPackage.generation.events.queued"),
    extracting: t("studyPackage.generation.events.extracting"),
    generating: t("studyPackage.generation.events.generating"),
    // AI-provider quota exhaustion, not a failure — see server/CLAUDE.md's
    // reliability notes and routes/packages.js's markWaitingForAi. The real
    // progressDetail (set server-side to the same friendly message) fires
    // its own event right after this one via the watcher below, so this
    // status-transition line stays a short, distinct feed entry rather than
    // duplicating that longer text.
    waiting_for_ai: t("studyPackage.generation.events.waiting_for_ai"),
    completed: t("studyPackage.generation.events.completed"),
    failed: null, // handled specially below, using the real generationError text
  };
  const events = reactive([]);
  let seenStatus = null;
  let seenProgressDetail = null;
  let seq = 0;
  let lastEventAt = 0;

  function pushEvent(text) {
    const now = Date.now();
    events.push({ id: seq++, text, at: now });
    lastEventAt = now;
    if (events.length > 60) events.splice(0, events.length - 60); // bounded — a long chunked run shouldn't grow this forever
  }

  watch(
    () => [pkgRef.value?.status, pkgRef.value?.progressDetail, pkgRef.value?.generationError],
    ([status, detail, error]) => {
      if (!status) return;
      if (status !== seenStatus) {
        seenStatus = status;
        if (status === "failed") pushEvent(error || t("studyPackage.generation.events.failedDefault"));
        else if (STATUS_EVENT_TEXT[status]) pushEvent(STATUS_EVENT_TEXT[status]);
      }
      if (detail && detail !== seenProgressDetail) {
        seenProgressDetail = detail;
        pushEvent(detail);
      }
    },
    { immediate: true }
  );

  // A real, honest "still working" ping — driven by actual elapsed time
  // since the last real event, not a fake progress claim — so a long
  // single-call generation (which has no progressDetail at all) doesn't
  // leave the feed looking frozen for 60-90 seconds straight.
  function maybePingAmbient(elapsedSinceStartMs) {
    const p = pkgRef.value;
    if (!p || p.status !== "generating" || p.progressDetail) return;
    const now = Date.now();
    if (now - lastEventAt >= AMBIENT_PING_INTERVAL_MS) {
      pushEvent(t("studyPackage.generation.events.stillWorking", { seconds: Math.round(elapsedSinceStartMs / 1000) }));
    }
  }

  const stages = computed(() => {
    const p = pkgRef.value;
    return STAGE_DEFS.map((def) => ({ id: def.id, done: p ? def.isDone(p) : false }));
  });
  const activeStageId = computed(() => stages.value.find((s) => !s.done)?.id ?? "finalizing");
  const currentActivity = computed(() => pkgRef.value?.progressDetail || null);

  return { events, stages, activeStageId, currentActivity, maybePingAmbient };
}
