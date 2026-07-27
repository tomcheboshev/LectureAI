import { createHead } from "@unhead/vue/client";
import { createSsrApp } from "./app.js";
import { useThemeStore } from "./stores/theme.js";
import "./style.css";

const { app } = createSsrApp();
app.use(createHead());

// Client-only: reads localStorage/matchMedia, so this must never run
// during prerendering — the SSR default (light theme) is exactly what
// should be baked into the static HTML instead.
useThemeStore().init();

// Mounts fresh over any prerendered markup rather than hydrating it — see
// app.js's comment for why.
app.mount("#app");
