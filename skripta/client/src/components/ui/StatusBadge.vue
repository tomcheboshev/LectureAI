<template>
  <span class="badge inline-flex items-center gap-1.5" :class="badgeClass">
    <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="dotClass"></span>
    {{ label }}
    <slot />
  </span>
</template>

<script setup>
import { computed } from "vue";

const props = defineProps({
  variant: { type: String, required: true, validator: (v) => ["success", "warning", "danger", "neutral", "pending"].includes(v) },
  label: { type: String, required: true },
});

// "pending" reuses the warning badge's amber tint (a pending/awaiting-action
// state is visually a caution, not a hard warning or a neutral fact) — kept
// as its own variant name rather than aliasing callers to "warning" because
// the two mean different things semantically even though they share a color.
const badgeClass = computed(() => ({
  success: "badge-success",
  warning: "badge-warning",
  pending: "badge-warning",
  danger: "badge-danger",
  neutral: "",
}[props.variant]));

const dotClass = computed(() => ({
  success: "bg-success",
  warning: "bg-warning",
  pending: "bg-warning animate-pulse",
  danger: "bg-danger",
  neutral: "bg-slate-400 dark:bg-slate-500",
}[props.variant]));
</script>
