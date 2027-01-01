<script setup>
/* Adapted from the pinned Soybean Admin component; see PROVENANCE.md. */
import { computed, ref, nextTick } from "vue";
import { NButton, NCheckbox, NDivider, NIcon, NPopover } from "naive-ui";
const props = defineProps({ columns: { type: Array, required: true } });
const emit = defineEmits(["toggle"]);
const open = ref(false);
const triggerButton = ref(null);
async function closeSettings() {
  open.value = false;
  await nextTick();
  triggerButton.value?.$el?.focus?.();
}
const visibleStats = computed(() => {
  const editable = props.columns.filter((col) => !col.locked);
  return {
    total: editable.length,
    checked: editable.filter((col) => col.checked).length,
  };
});
const selectAllChecked = computed(
  () =>
    visibleStats.value.total > 0 &&
    visibleStats.value.checked === visibleStats.value.total,
);
const selectAllIndeterminate = computed(
  () =>
    visibleStats.value.checked > 0 &&
    visibleStats.value.checked < visibleStats.value.total,
);
function toggleSelectAll(checked) {
  for (const column of props.columns)
    if (!column.locked) emit("toggle", column.key, checked);
}
</script>
<template>
  <NPopover placement="bottom-end" trigger="click" v-model:show="open">
    <template #trigger>
      <NButton
        size="small"
        ref="triggerButton"
        :aria-expanded="open"
        @keydown.esc.stop.prevent="closeSettings"
      >
        <template #icon
          ><NIcon aria-hidden="true"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
            >
              <path d="M3 6h7m4 0h7M3 12h12m4 0h2M3 18h4m4 0h10" />
              <circle cx="12" cy="6" r="2" />
              <circle cx="17" cy="12" r="2" />
              <circle cx="9" cy="18" r="2" /></svg></NIcon
        ></template>
        列设置
      </NButton>
    </template>
    <div class="column-settings" @keydown.esc.stop.prevent="closeSettings">
      <div class="setting-row">
        <NCheckbox
          :checked="selectAllChecked"
          :indeterminate="selectAllIndeterminate"
          :disabled="!visibleStats.total"
          @update:checked="toggleSelectAll"
          >全选</NCheckbox
        >
      </div>
      <NDivider class="setting-divider" />
      <div class="setting-options">
        <div v-for="item in columns" :key="item.key" class="setting-row">
          <NCheckbox
            :disabled="item.locked"
            :checked="item.checked"
            @update:checked="emit('toggle', item.key, $event)"
          >
            <component
              v-if="typeof item.title === 'function'"
              :is="item.title"
            />
            <template v-else>{{ item.title }}</template>
          </NCheckbox>
        </div>
      </div>
    </div>
  </NPopover>
</template>
<style scoped>
.column-settings {
  min-width: 108px;
}
.setting-options {
  max-height: 200px;
  overflow-y: auto;
}
.setting-row {
  min-height: 36px;
  display: flex;
  align-items: center;
}
.setting-divider {
  margin: 4px 0;
}
</style>
