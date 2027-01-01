<script setup>
/* Soybean Admin v2.3.1 src/components/custom/button-icon.vue (MIT).
   The gateway supplies bundled slot icons, no Iconify service or utility-class merger. */
import { NButton, NTooltip } from "naive-ui";
defineOptions({ name: "ButtonIcon", inheritAttrs: false });
defineProps({
  tooltipContent: { type: String, default: "" },
  tooltipPlacement: { type: String, default: "bottom" },
  zIndex: { type: Number, default: 98 },
});
</script>

<template>
  <NTooltip
    :placement="tooltipPlacement"
    :z-index="zIndex"
    :disabled="!tooltipContent"
  >
    <template #trigger>
      <NButton quaternary class="soy-header-button" v-bind="$attrs">
        <span class="soy-icon-slot"><slot /></span>
      </NButton>
    </template>
    {{ tooltipContent }}
  </NTooltip>
</template>

<style scoped>
.soy-header-button {
  height: 36px;
  min-width: 36px;
  padding-inline: 8px;
}
.soy-icon-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
@media (pointer: coarse) {
  .soy-header-button {
    min-height: 44px;
    min-width: 44px;
  }
}
</style>
