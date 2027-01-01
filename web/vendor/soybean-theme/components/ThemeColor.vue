<script setup>
// Adapted from Soybean Admin v2.3.1 appearance/modules/theme-color.vue.
import { NColorPicker, NDivider, NSwitch, NTooltip, NIcon } from "naive-ui";
import SettingItem from "./SettingItem.vue";
defineOptions({ name: "ThemeColor" });
defineProps({ controller: { type: Object, required: true } });

// Retained upstream swatch set.
const swatches = [
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#a855f7",
  "#0ea5e9",
  "#06b6d4",
  "#f43f5e",
  "#ef4444",
  "#ec4899",
  "#d946ef",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#84cc16",
  "#22c55e",
  "#10b981",
];
</script>

<template>
  <NDivider>主题颜色</NDivider>
  <div class="soybean-setting-stack">
    <SettingItem label="推荐色">
      <template #suffix>
        <NTooltip placement="top">
          <template #trigger
            ><NIcon size="16" aria-label="推荐色说明"
              ><svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5m0-8h.01" /></svg></NIcon
          ></template>
          根据所选颜色计算推荐色板。
        </NTooltip>
      </template>
      <NSwitch
        :value="controller.settings.value.recommendColor"
        @update:value="(value) => controller.setFlag('recommendColor', value)"
      />
    </SettingItem>
    <SettingItem label="主色">
      <div class="soybean-color-picker">
        <NColorPicker
          :value="controller.themeColors.value.primary"
          :show-alpha="false"
          :modes="['hex']"
          :swatches="swatches"
          data-testid="theme-color-primary"
          @update:value="
            (color) => controller.updateThemeColors('primary', color)
          "
        />
      </div>
    </SettingItem>
    <p class="soybean-theme-description">
      审批结果、错误和警告使用固定状态色，不随主色改变。
    </p>
  </div>
</template>
