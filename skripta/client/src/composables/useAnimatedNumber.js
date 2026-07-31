import { ref, watch, onUnmounted } from "vue";

// Eases a displayed number toward a real target value instead of snapping —
// used for the progress percentage so each real update (from polling) feels
// alive rather than jumping instantly. Purely cosmetic interpolation between
// two real values, never inventing a number that isn't the real target.
export function useAnimatedNumber(targetRef, { duration = 600 } = {}) {
  const display = ref(targetRef.value ?? 0);
  let frameId = null;

  function animateTo(target) {
    const start = display.value;
    const delta = target - start;
    if (delta === 0) return;
    const startTime = performance.now();
    if (frameId) cancelAnimationFrame(frameId);

    function tick(now) {
      const t = Math.min((now - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
      display.value = Math.round(start + delta * eased);
      if (t < 1) frameId = requestAnimationFrame(tick);
    }
    frameId = requestAnimationFrame(tick);
  }

  watch(targetRef, (value) => animateTo(value ?? 0));
  onUnmounted(() => frameId && cancelAnimationFrame(frameId));

  return display;
}
