<template>
  <div v-if="items.length" class="data-chart rich-content-block">
    <p class="data-chart-title">{{ chart.title }}</p>
    <div class="data-chart-rows">
      <div v-for="(item, i) in items" :key="i" class="data-chart-row">
        <span class="data-chart-label">{{ item.label }}</span>
        <div class="data-chart-track">
          <div class="data-chart-fill" :style="{ width: barWidth(item.value) + '%' }"></div>
        </div>
        <span class="data-chart-value">{{ formatValue(item.value) }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";

const props = defineProps({
  chart: {
    type: Object,
    required: true,
    validator: (c) => typeof c === "object" && c !== null && "title" in c && Array.isArray(c.items),
  },
});

// The validator only warns in dev and never blocks rendering, so a malformed
// chart (e.g. from the /regenerate path, which doesn't run this data through
// the backend sanitizer) can still reach this component at runtime — guard
// items to a real array here rather than trusting the prop shape.
const items = computed(() => (Array.isArray(props.chart?.items) ? props.chart.items : []));
const maxValue = computed(() => Math.max(...items.value.map((item) => Number(item.value) || 0), 1));

function barWidth(value) {
  return Math.max(((Number(value) || 0) / maxValue.value) * 100, 2);
}

// A unit like "%" reads correctly glued to the number ("500%"); a word-based
// unit like "million people" needs a space ("500 million people") or the two
// visually merge into one unreadable token ("500million people").
function formatValue(value) {
  const unit = props.chart.unit || "";
  const separator = unit && !unit.startsWith("%") ? " " : "";
  return `${value}${separator}${unit}`;
}
</script>
