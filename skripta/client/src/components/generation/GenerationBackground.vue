<template>
  <canvas ref="canvasRef" class="absolute inset-0 w-full h-full" aria-hidden="true"></canvas>
</template>

<script setup>
// A slow, GPU-cheap constellation field — a few hundred points connected by
// faint static lines where they happen to be close together, drifting as one
// rigid group (no per-vertex CPU work per frame) plus a subtle camera sway
// for depth/parallax. THREE is dynamic-imported (same lazy pattern as
// useMermaid.js) since it's a large dependency this page is the only user of.
import { ref } from "vue";
import { useThreeScene } from "../../composables/useThreeScene.js";

const props = defineProps({
  // 0-100, real generation progress — nudges drift speed slightly so the
  // background feels a little more "energetic" as work progresses, without
  // pretending to encode any specific fact about what's happening.
  progress: { type: Number, default: 0 },
  // Visual boost multiplier (point size/opacity/base drift speed) — the
  // Generation Experience wants this calm (default 1, an ongoing task
  // shouldn't be visually loud), while a marketing hero can afford to be
  // more eye-catching. Read once at setup, not meant to change after mount.
  intensity: { type: Number, default: 1 },
});

const canvasRef = ref(null);

const PARTICLE_COUNT = 420;
const FIELD_RADIUS = 9;
const LINK_DISTANCE = 1.6;

useThreeScene(canvasRef, ({ canvas, width, height }) => {
  let THREE;
  let scene, camera, renderer, group, particles, lines;

  // useThreeScene calls build() synchronously from onMounted, but the THREE
  // import is async — so scene setup itself happens inside a promise and
  // onFrame/onResize/dispose start as no-ops until it resolves. A generation
  // typically runs 30-90s, so a few skipped frames while the chunk loads is
  // invisible in practice.
  let ready = false;

  import("three").then((mod) => {
    THREE = mod;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 100);
    camera.position.z = 6;

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);

    group = new THREE.Group();
    scene.add(group);

    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const colors = new Float32Array(PARTICLE_COUNT * 3);
    const blue = new THREE.Color("#5b8cff");
    const cyan = new THREE.Color("#22d3ee");
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const r = FIELD_RADIUS * Math.cbrt(Math.random());
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i * 3 + 2] = r * Math.cos(phi);
      const mixed = blue.clone().lerp(cyan, Math.random());
      colors[i * 3] = mixed.r;
      colors[i * 3 + 1] = mixed.g;
      colors[i * 3 + 2] = mixed.b;
    }
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    particleGeometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const particleMaterial = new THREE.PointsMaterial({
      size: 0.045 * props.intensity,
      vertexColors: true,
      transparent: true,
      opacity: Math.min(0.85 * props.intensity, 1),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    particles = new THREE.Points(particleGeometry, particleMaterial);
    group.add(particles);

    // Static constellation links: computed once at setup (O(n^2) over 420
    // points is a few hundredths of a millisecond, done exactly once, never
    // per frame) rather than recomputed every frame.
    const linkPositions = [];
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      for (let j = i + 1; j < PARTICLE_COUNT; j++) {
        const dx = positions[i * 3] - positions[j * 3];
        const dy = positions[i * 3 + 1] - positions[j * 3 + 1];
        const dz = positions[i * 3 + 2] - positions[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz < LINK_DISTANCE * LINK_DISTANCE) {
          linkPositions.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
          linkPositions.push(positions[j * 3], positions[j * 3 + 1], positions[j * 3 + 2]);
        }
      }
    }
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(linkPositions), 3));
    const lineMaterial = new THREE.LineBasicMaterial({ color: "#3b82f6", transparent: true, opacity: Math.min(0.12 * props.intensity, 0.4), blending: THREE.AdditiveBlending });
    lines = new THREE.LineSegments(lineGeometry, lineMaterial);
    group.add(lines);

    ready = true;
  });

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
      const speed = (0.02 + (props.progress / 100) * 0.015) * props.intensity;
      group.rotation.y = elapsed * speed;
      group.rotation.x = Math.sin(elapsed * 0.05) * 0.08 * props.intensity;
      camera.position.x = Math.sin(elapsed * 0.08) * 0.35 * props.intensity;
      camera.position.y = Math.cos(elapsed * 0.065) * 0.25 * props.intensity;
      camera.lookAt(0, 0, 0);
    },
    onResize(w, h) {
      if (!camera) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
    dispose() {
      if (!ready) return;
      particles.geometry.dispose();
      particles.material.dispose();
      lines.geometry.dispose();
      lines.material.dispose();
    },
  };
});
</script>
