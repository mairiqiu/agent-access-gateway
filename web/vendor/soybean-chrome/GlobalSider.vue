<script setup>
/* Soybean Admin v2.3.1 global-sider/global-logo/vertical-menu, single-layout adapter. */
import { NMenu, NScrollbar } from "naive-ui";
import DarkModeContainer from "./DarkModeContainer.vue";
defineProps({ collapsed: Boolean, options: Array, value: String });
const emit = defineEmits(["navigate"]);
</script>

<template>
  <DarkModeContainer class="soy-global-sider">
    <button
      class="soy-global-logo"
      type="button"
      aria-label="返回授权审批"
      @click="emit('navigate', 'approvals')"
    >
      <span class="soy-system-logo"><slot name="logo" /></span>
      <h2 v-show="!collapsed">Agent Access Gateway</h2>
    </button>
    <NScrollbar class="soy-global-menu">
      <NMenu
        mode="vertical"
        :value="value"
        :collapsed="collapsed"
        :collapsed-width="64"
        :collapsed-icon-size="22"
        :options="options"
        :indent="18"
        @update:value="emit('navigate', $event)"
      />
    </NScrollbar>
  </DarkModeContainer>
</template>

<style scoped>
.soy-global-sider {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  background: var(--surface);
}
.soy-global-logo {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 56px;
  overflow: hidden;
  white-space: nowrap;
  color: var(--accent);
  border: 0;
  padding: 0 4px;
  background: transparent;
  cursor: pointer;
}
.soy-global-logo:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -3px;
}
.soy-system-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
}
.soy-system-logo :deep(.n-icon) {
  font-size: 32px !important;
}
.soy-global-logo h2 {
  padding-left: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--accent);
  font-size: 14px;
  letter-spacing: -0.015em;
  font-weight: 700;
  line-height: 1.5;
}
@media (max-width: 700px) {
  .soy-global-logo h2 {
    font-size: 16px;
  }
}
.soy-global-menu {
  flex: 1;
  min-height: 0;
}
</style>
