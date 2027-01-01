<script setup>
// Adapted from Soybean Admin v2.3.1 components/common/theme-schema-switch.vue.
import { computed } from "vue";
import { NButton, NIcon, NTooltip } from "naive-ui";
defineOptions({ name: "ThemeSchemaSwitch" });
const props = defineProps({
  themeSchema: { type: String, required: true },
  showTooltip: { type: Boolean, default: true },
  tooltipPlacement: { type: String, default: "bottom" },
});
const emit = defineEmits(["switch"]);
const icons = {
  light:
    "M12 2v2M12 20v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
  dark: "M20.9 13.35a9 9 0 0 1-10.25-10.25A9 9 0 1 0 20.9 13.35Z",
  auto: "M3 4h18v13H3zM8 21h8m-4-4v4M7 13l2.5-5 2.5 5m-4-2h3",
};
const labels = { light: "浅色", dark: "深色", auto: "跟随系统" };
const icon = computed(() => icons[props.themeSchema] || icons.light);
const tooltipContent = computed(
  () => "切换主题（当前：" + (labels[props.themeSchema] || labels.light) + "）",
);
</script>
<template>
  <NTooltip :disabled="!showTooltip" :placement="tooltipPlacement">
    <template #trigger>
      <NButton
        quaternary
        circle
        size="small"
        :aria-label="tooltipContent"
        data-testid="theme-mode-toggle"
        @click="emit('switch')"
      >
        <template #icon
          ><NIcon size="20"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path :d="icon" /></svg></NIcon
        ></template>
      </NButton>
    </template>
    {{ tooltipContent }}
  </NTooltip>
</template>
