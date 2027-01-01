<script setup>
/* Soybean Admin v2.3.1 global-header + global-breadcrumb: the one gateway
   breadcrumb requires neither the upstream route store nor a nested dropdown. */
import { NBreadcrumb, NBreadcrumbItem } from "naive-ui";
defineProps({ mobile: Boolean, pageLabel: String });
</script>

<template>
  <div class="soy-global-header">
    <div class="soy-header-left">
      <NBreadcrumb v-if="!mobile" aria-label="当前位置">
        <NBreadcrumbItem>
          <span class="soy-breadcrumb-content"
            ><slot name="page-icon" />{{ pageLabel }}</span
          >
        </NBreadcrumbItem>
      </NBreadcrumb>
      <span v-else class="soy-mobile-page">{{ pageLabel }}</span>
    </div>
    <div class="soy-header-right"><slot /></div>
  </div>
</template>

<style scoped>
.soy-global-header {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  padding-inline-end: 12px;
}
.soy-header-left {
  height: 100%;
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  align-items: center;
  overflow: hidden;
  padding-left: 12px;
}
.soy-breadcrumb-content {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  gap: 4px;
}
.soy-breadcrumb-content :deep(.n-icon) {
  font-size: 16px !important;
}
.soy-header-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
}
.soy-mobile-page {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-strong);
}
@media (max-width: 700px) {
  .soy-global-header {
    padding-inline-end: max(5px, env(safe-area-inset-right));
  }
  .soy-header-left {
    padding-left: 4px;
  }
}
</style>
