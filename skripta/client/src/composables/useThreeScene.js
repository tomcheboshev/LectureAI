import { onMounted, onUnmounted } from "vue";

// Shared Three.js scene lifecycle for the Generation Experience's background
// and AI Core — both need the exact same boilerplate (renderer setup, resize
// handling, pause-when-hidden, respect prefers-reduced-motion, full teardown
// on unmount) so it lives here once instead of being duplicated per scene.
// The caller only supplies what's actually different: the scene contents and
// the per-frame update. THREE itself is never imported here — each calling
// component dynamic-imports it (same lazy-load pattern as useMermaid.js), so
// this shared file never forces the ~600KB three.js chunk into a page that
// doesn't render either scene. Because that import is async, renderer/scene/
// camera are undefined for the first several animation-frame ticks — every
// access to them below is guarded rather than assumed ready.

export function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

// `build({ canvas, width, height })` returns getters/values for `renderer`/
// `scene`/`camera` (undefined until the caller's own async setup resolves),
// plus `onFrame(elapsedSeconds, deltaSeconds)`, `onResize(width, height)`,
// and `dispose()`. The render loop always runs (so a not-yet-ready scene
// starts rendering the moment it becomes ready, with no extra wiring) — but
// `onFrame`, the part that actually animates anything, is called on every
// tick only when motion is allowed, and exactly once (elapsed=0) when the
// user prefers reduced motion, so the scene still appears but never moves.
export function useThreeScene(canvasRef, build) {
  let handle = null;
  let frameId = null;
  let resizeObserver = null;
  let paused = false;
  let lastTime = 0;
  let announcedStatic = false;

  function frameLoop(nowMs) {
    if (paused) return;
    const elapsed = nowMs / 1000;
    const delta = Math.min((nowMs - lastTime) / 1000, 0.1); // clamp so a stalled/backgrounded tab doesn't animate a huge catch-up jump
    lastTime = nowMs;

    if (prefersReducedMotion()) {
      if (!announcedStatic) {
        handle.onFrame?.(0, 0);
        announcedStatic = true;
      }
    } else {
      handle.onFrame?.(elapsed, delta);
    }

    if (handle.renderer && handle.scene && handle.camera) {
      handle.renderer.render(handle.scene, handle.camera);
    }
    frameId = requestAnimationFrame(frameLoop);
  }

  function resize() {
    const canvas = canvasRef.value;
    if (!canvas || !handle?.renderer || !handle?.camera) return;
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    handle.renderer.setSize(w, h, false);
    if (handle.camera.isPerspectiveCamera) {
      handle.camera.aspect = w / h;
      handle.camera.updateProjectionMatrix();
    }
    handle.onResize?.(w, h);
  }

  function handleVisibility() {
    paused = document.hidden;
    if (!paused && frameId === null) {
      lastTime = performance.now();
      frameId = requestAnimationFrame(frameLoop);
    }
  }

  onMounted(() => {
    const canvas = canvasRef.value;
    if (!canvas) return;
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;

    handle = build({ canvas, width: w, height: h });

    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas.parentElement);
    document.addEventListener("visibilitychange", handleVisibility);

    lastTime = performance.now();
    frameId = requestAnimationFrame(frameLoop);
  });

  onUnmounted(() => {
    document.removeEventListener("visibilitychange", handleVisibility);
    resizeObserver?.disconnect();
    if (frameId) cancelAnimationFrame(frameId);
    frameId = null;
    handle?.dispose?.();
    handle = null;
  });
}
