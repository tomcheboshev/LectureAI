import { ref, computed, onMounted, onUnmounted } from "vue";

// Real elapsed time (from the package's actual createdAt, not "when this
// component happened to mount") plus a live estimated-remaining figure
// derived from THIS run's own observed progress rate — never a fabricated
// countdown. Before there's enough real progress to extrapolate from, the
// estimate is simply absent rather than guessed.
export function useElapsedEstimate(startedAt, progress) {
  const now = ref(Date.now());
  let timer = null;

  onMounted(() => {
    timer = setInterval(() => (now.value = Date.now()), 1000);
  });
  onUnmounted(() => clearInterval(timer));

  const elapsedSeconds = computed(() => {
    const start = startedAt.value ? new Date(startedAt.value).getTime() : now.value;
    return Math.max(0, Math.floor((now.value - start) / 1000));
  });

  const estimatedRemainingSeconds = computed(() => {
    const p = progress.value;
    // Below ~3% the observed rate is too noisy (a single early status jump
    // can imply an absurd rate) to extrapolate from honestly — show nothing
    // rather than a wild guess.
    if (!p || p < 3 || p >= 100 || elapsedSeconds.value < 2) return null;
    const ratePerSecond = p / elapsedSeconds.value;
    if (!ratePerSecond) return null;
    return Math.max(0, Math.round((100 - p) / ratePerSecond));
  });

  function formatDuration(totalSeconds) {
    if (totalSeconds == null) return null;
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  return {
    elapsedSeconds,
    estimatedRemainingSeconds,
    formattedElapsed: computed(() => formatDuration(elapsedSeconds.value)),
    formattedRemaining: computed(() => formatDuration(estimatedRemainingSeconds.value)),
  };
}
