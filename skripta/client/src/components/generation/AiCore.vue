<template>
  <div class="relative w-full h-full">
    <canvas ref="canvasRef" class="absolute inset-0 w-full h-full" aria-hidden="true"></canvas>
  </div>
</template>

<script setup>
// The generation centerpiece: a rotating, glowing crystalline core with an
// orbiting energy ring. Reacts to REAL props only — progress (0-100) and
// state (queued/extracting/generating/completed/failed) as reported by the
// backend poll, never a fabricated animation timeline of its own. "Glow" is
// faked cheaply via a couple of additively-blended, slightly larger
// transparent shells behind the core rather than a full bloom postprocessing
// pass — visually close enough for this use and avoids the extra bundle
// weight/complexity of three/examples/jsm's EffectComposer.
import { ref, watch } from "vue";
import { useThreeScene } from "../../composables/useThreeScene.js";

const props = defineProps({
  progress: { type: Number, default: 0 },
  state: { type: String, default: "queued" }, // queued | extracting | generating | waiting_for_ai | completed | failed
});

const canvasRef = ref(null);

const STATE_COLOR = {
  queued: { core: "#5b8cff", glow: "#3b82f6" },
  extracting: { core: "#5b9dff", glow: "#38bdf8" },
  generating: { core: "#3fc7ff", glow: "#22d3ee" },
  // A calm amber-gold, deliberately distinct from `failed`'s more alarming
  // amber — this is a paused-but-fine, self-resolving wait (AI provider
  // quota), not an error.
  waiting_for_ai: { core: "#fbbf24", glow: "#fcd34d" },
  completed: { core: "#7dd8ff", glow: "#5eead4" },
  failed: { core: "#f59e0b", glow: "#f59e0b" },
};

let flashStartElapsed = null;
watch(
  () => props.state,
  (state, prev) => {
    if (state === "completed" && prev !== "completed") flashStartElapsed = "pending"; // resolved to a real elapsed time on the next frame
  }
);

useThreeScene(canvasRef, ({ canvas, width, height }) => {
  let THREE;
  let scene, camera, renderer, group, core, wireframe, ring, glowInner, glowOuter;
  let ready = false;

  import("three").then((mod) => {
    THREE = mod;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 50);
    camera.position.z = 5.2;

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);

    group = new THREE.Group();
    scene.add(group);

    scene.add(new THREE.AmbientLight("#1e293b", 1.2));
    const key = new THREE.PointLight("#7dd8ff", 6, 20);
    key.position.set(2, 2, 3);
    scene.add(key);

    const coreGeometry = new THREE.IcosahedronGeometry(1, 2);
    const coreMaterial = new THREE.MeshStandardMaterial({
      color: STATE_COLOR.queued.core,
      emissive: STATE_COLOR.queued.core,
      emissiveIntensity: 0.6,
      metalness: 0.3,
      roughness: 0.25,
      flatShading: true,
    });
    core = new THREE.Mesh(coreGeometry, coreMaterial);
    group.add(core);

    const wireGeometry = new THREE.IcosahedronGeometry(1.16, 1);
    const wireMaterial = new THREE.MeshBasicMaterial({ color: STATE_COLOR.queued.glow, wireframe: true, transparent: true, opacity: 0.35 });
    wireframe = new THREE.Mesh(wireGeometry, wireMaterial);
    group.add(wireframe);

    // Fake bloom: two oversized, low-opacity, additively-blended shells
    // behind the core read as a soft glow without a real postprocessing pass.
    const glowMaterialInner = new THREE.MeshBasicMaterial({ color: STATE_COLOR.queued.glow, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false });
    glowInner = new THREE.Mesh(new THREE.SphereGeometry(1.4, 24, 24), glowMaterialInner);
    group.add(glowInner);
    const glowMaterialOuter = new THREE.MeshBasicMaterial({ color: STATE_COLOR.queued.glow, transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false });
    glowOuter = new THREE.Mesh(new THREE.SphereGeometry(1.85, 24, 24), glowMaterialOuter);
    group.add(glowOuter);

    // A thin orbiting ring of small points — the "energy" ring.
    const RING_COUNT = 140;
    const ringPositions = new Float32Array(RING_COUNT * 3);
    for (let i = 0; i < RING_COUNT; i++) {
      const t = (i / RING_COUNT) * Math.PI * 2;
      const jitter = (Math.random() - 0.5) * 0.06;
      ringPositions[i * 3] = Math.cos(t) * (2.05 + jitter);
      ringPositions[i * 3 + 1] = Math.sin(t) * (2.05 + jitter) * 0.35;
      ringPositions[i * 3 + 2] = Math.sin(t * 3) * 0.12;
    }
    const ringGeometry = new THREE.BufferGeometry();
    ringGeometry.setAttribute("position", new THREE.BufferAttribute(ringPositions, 3));
    const ringMaterial = new THREE.PointsMaterial({ color: STATE_COLOR.queued.glow, size: 0.045, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false });
    ring = new THREE.Points(ringGeometry, ringMaterial);
    group.add(ring);

    ready = true;
  });

  function applyStateColor() {
    const c = STATE_COLOR[props.state] ?? STATE_COLOR.queued;
    const coreColor = new THREE.Color(c.core);
    const glowColor = new THREE.Color(c.glow);
    core.material.color.lerp(coreColor, 0.06);
    core.material.emissive.lerp(coreColor, 0.06);
    wireframe.material.color.lerp(glowColor, 0.06);
    glowInner.material.color.lerp(glowColor, 0.06);
    glowOuter.material.color.lerp(glowColor, 0.06);
    ring.material.color.lerp(glowColor, 0.06);
  }

  return {
    get renderer() {
      return renderer;
    },
    get scene() {
      return scene;
    },
    get camera() {
      return camera;
    },
    onFrame(elapsed) {
      if (!ready) return;
      applyStateColor();

      const progressFraction = Math.min(Math.max(props.progress, 0), 100) / 100;
      const rotationSpeed = 0.15 + progressFraction * 0.25;
      group.rotation.y = elapsed * rotationSpeed;
      wireframe.rotation.y = -elapsed * rotationSpeed * 0.6;
      wireframe.rotation.x = elapsed * 0.1;
      ring.rotation.z = elapsed * (0.25 + progressFraction * 0.35);

      // Breathing pulse — amplitude/speed rise gently with progress so the
      // core reads as "building energy" the closer generation gets to done.
      const pulseSpeed = 1.1 + progressFraction * 0.6;
      const pulseAmplitude = 0.05 + progressFraction * 0.05;
      let scale = 1 + Math.sin(elapsed * pulseSpeed) * pulseAmplitude;
      let emissiveBoost = 0;

      if (props.state === "failed") {
        scale = 1 + Math.sin(elapsed * 0.6) * 0.02; // calmer, subdued — not alarming, just clearly not "active"
      }

      if (flashStartElapsed === "pending") flashStartElapsed = elapsed;
      if (flashStartElapsed !== null && props.state === "completed") {
        const t = elapsed - flashStartElapsed;
        const FLASH_DURATION = 1.3;
        if (t < FLASH_DURATION) {
          const eased = Math.sin((t / FLASH_DURATION) * Math.PI); // rises then eases back down
          emissiveBoost = eased * 1.6;
          scale *= 1 + eased * 0.18;
        } else {
          emissiveBoost = 0.35; // settle on a steady brighter glow once "done"
        }
      }

      core.material.emissiveIntensity = 0.6 + progressFraction * 0.5 + emissiveBoost;
      group.scale.setScalar(scale);
      glowInner.scale.setScalar(scale * (1 + emissiveBoost * 0.1));
      glowOuter.scale.setScalar(scale * (1 + emissiveBoost * 0.15));
    },
    onResize(w, h) {
      if (!camera) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
    dispose() {
      if (!ready) return;
      core.geometry.dispose();
      core.material.dispose();
      wireframe.geometry.dispose();
      wireframe.material.dispose();
      glowInner.geometry.dispose();
      glowInner.material.dispose();
      glowOuter.geometry.dispose();
      glowOuter.material.dispose();
      ring.geometry.dispose();
      ring.material.dispose();
    },
  };
});
</script>
