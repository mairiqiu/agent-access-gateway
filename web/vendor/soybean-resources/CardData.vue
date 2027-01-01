<script setup>
/* src/views/home/modules/card-data.vue, Soybean Admin v2.3.1 (MIT). */
import { NCard, NGrid, NGi } from "naive-ui";
import { computed } from "vue";
const props = defineProps({
  stats: { type: Array, required: true },
  glyph: { type: Function, required: true },
});
const colors = [
  { start: "#ec4786", end: "#b955a4", icon: "approvals" },
  { start: "#865ec0", end: "#5144b4", icon: "shield" },
  { start: "#56cdf3", end: "#719de3", icon: "devices" },
];
const cardData = computed(() =>
  props.stats.map((item, i) => ({
    key: item.label,
    title: item.label,
    value: item.value,
    unit: item.suffix,
    color: colors[i],
    icon: colors[i].icon,
  })),
);
function getGradientColor(color) {
  return `linear-gradient(to bottom right, ${color.start}, ${color.end})`;
}
</script>
<template>
  <NCard :bordered="false" size="small" class="card-wrapper">
    <NGrid cols="1 600:3" :x-gap="16" :y-gap="16">
      <NGi v-for="item in cardData" :key="item.key">
        <div
          class="gradient-bg px-16px pb-4px pt-8px text-white"
          :style="{ backgroundImage: getGradientColor(item.color) }"
        >
          <h3 class="text-16px">{{ item.title }}</h3>
          <div class="metric-line flex-y-center justify-between pt-12px">
            <component :is="() => glyph(item.icon)" aria-hidden="true" />
            <span class="metric-value text-30px"
              >{{ item.value }}<small>{{ item.unit }}</small></span
            >
          </div>
        </div>
      </NGi>
    </NGrid>
  </NCard>
</template>
<style scoped>
.gradient-bg {
  border-radius: var(--aag-theme-radius, 6px);
}
.gradient-bg h3 {
  color: inherit;
  margin: 0;
}
.metric-line :deep(.n-icon) {
  width: 32px;
  height: 32px;
  font-size: 32px !important;
}
.metric-value {
  line-height: 1.3;
}
.metric-value small {
  font-size: 0.45em;
  margin-inline-start: 4px;
}
</style>
