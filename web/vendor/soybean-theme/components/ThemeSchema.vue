<script setup>
// Adapted from Soybean Admin v2.3.1 appearance/modules/theme-schema.vue.
import { NDivider, NTabs, NTab, NIcon } from "naive-ui";
defineOptions({ name: "ThemeSchema" });
defineProps({ controller: { type: Object, required: true } });
const modes = [
  {
    key: "light",
    label: "浅色",
    icon: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
  },
  {
    key: "dark",
    label: "深色",
    icon: "M20.9 13.35a9 9 0 0 1-10.25-10.25A9 9 0 1 0 20.9 13.35Z",
  },
  {
    key: "auto",
    label: "系统",
    icon: "M3 4h18v13H3zM8 21h8m-4-4v4M7 13l2.5-5 2.5 5m-4-2h3",
  },
];
</script>
<template>
  <NDivider>主题模式</NDivider>
  <div class="soybean-setting-stack schema-stack">
    <div class="soybean-theme-segments">
      <NTabs
        :key="controller.mode.value"
        type="segment"
        size="small"
        :value="controller.mode.value"
        @update:value="controller.setMode"
      >
        <NTab v-for="item in modes" :key="item.key" :name="item.key">
          <span
            class="soybean-segment-label"
            :data-testid="'theme-mode-' + item.key"
          >
            <NIcon size="19"
              ><svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="item.icon" /></svg
            ></NIcon>
            <span>{{ item.label }}</span>
          </span>
        </NTab>
      </NTabs>
    </div>
  </div>
</template>
