<script setup>
// Adapted from Soybean Admin v2.3.1 layouts/modules/theme-drawer/index.vue.
import { NDrawer, NDrawerContent, NButton } from "naive-ui";
import AppearanceSettings from "./components/AppearanceSettings.vue";
defineOptions({ name: "ThemeDrawer" });
defineProps({ controller: { type: Object, required: true } });
</script>
<template>
  <NDrawer
    :show="controller.themeSettingsOpen.value"
    display-directive="show"
    width="min(90vw, 400px)"
    @update:show="(value) => (controller.themeSettingsOpen.value = value)"
  >
    <NDrawerContent title="主题配置" :native-scrollbar="false" closable>
      <div data-testid="theme-drawer" class="soybean-theme-drawer">
        <p class="soybean-theme-description">
          外观设置仅保存在这台浏览器，不改变账户或设备权限。
        </p>
        <AppearanceSettings :controller="controller" />
      </div>
      <template #footer>
        <div class="soybean-theme-footer">
          <NButton
            secondary
            data-testid="theme-reset"
            @click="controller.reset()"
            >重置配置</NButton
          >
          <NButton
            type="primary"
            data-testid="theme-settings-close"
            @click="controller.themeSettingsOpen.value = false"
            >完成</NButton
          >
        </div>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>
