<template>
  <div class="data-chart rich-content-block">
    <p class="data-chart-title">{{ chart.title }}</p>
    <div class="data-chart-rows">
      <div v-for="(item, i) in chart.items" :key="i" class="data-chart-row">
        <span class="data-chart-label">{{ item.label }}</span>
        <div class="data-chart-track">
          <div class="data-chart-fill" :style="{ width: barWidth(item.value) + '%' }"></div>
        </div>
        <span class="data-chart-value">{{ item.value }}{{ chart.unit }}</span>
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

const maxValue = computed(() => Math.max(...props.chart.items.map((item) => Number(item.value) || 0), 1));

function barWidth(value) {
  return Math.max(((Number(value) || 0) / maxValue.value) * 100, 2);
}
</script>
