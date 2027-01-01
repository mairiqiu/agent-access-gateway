<script setup>
// Adapted from Soybean Admin v2.3.1 appearance/modules/theme-radius.vue.
import { NDivider, NInputNumber } from "naive-ui";
import SettingItem from "./SettingItem.vue";
defineOptions({ name: "ThemeRadius" });
defineProps({ controller: { type: Object, required: true } });
</script>
<template>
  <NDivider>主题圆角</NDivider>
  <TransitionGroup tag="div" name="setting-list" class="soybean-setting-stack">
    <SettingItem key="1" label="主题圆角">
      <NInputNumber
        :value="controller.settings.value.themeRadius"
        size="small"
        :step="1"
        :min="0"
        :max="16"
        class="soybean-radius-input"
        :input-props="{
          'aria-label': '主题圆角',
          'data-testid': 'theme-radius',
        }"
        @update:value="controller.setRadius"
      />
    </SettingItem>
  </TransitionGroup>
</template>
