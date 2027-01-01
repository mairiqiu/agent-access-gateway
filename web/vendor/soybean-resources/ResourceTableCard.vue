<script setup>
/* Resource shell: example/src/views/manage/user/index.vue (pinned in PROVENANCE.md). */
import { computed, ref, onMounted, onBeforeUnmount } from "vue";
import { NCard, NDataTable } from "naive-ui";
import TableHeaderOperation from "./TableHeaderOperation.vue";
import "./utilities.generated.css";
const props = defineProps({
  title: { type: String, required: true },
  columns: { type: Array, required: true },
  data: { type: Array, required: true },
  rowKey: { type: Function, default: (row) => row.id },
  rowProps: Function,
  tableAttrs: Object,
  rowClassName: [Function, String],
  loading: Boolean,
  scrollX: Number,
  pagination: { type: [Object, Boolean], default: false },
  remote: Boolean,
});
const emit = defineEmits(["refresh", "update:page", "update:pageSize"]);
const hidden = ref(new Set());
function toggle(key, checked) {
  if (props.columns.find((c) => c.key === key)?.alwaysVisible) return;
  const keys = new Set(hidden.value);
  if (checked) keys.delete(key);
  else keys.add(key);
  hidden.value = keys;
}
const checks = computed(() =>
  props.columns.map((c, i) => ({
    key: c.key,
    title: c.title,
    checked: c.alwaysVisible || !hidden.value.has(c.key),
    locked:
      c.alwaysVisible ||
      (i === 0 && !props.columns.some((v) => v.alwaysVisible)),
  })),
);
const visibleColumns = computed(() =>
  props.columns.filter((c) =>
    checks.value.some(
      (check) => check.key === c.key && (check.checked || check.locked),
    ),
  ),
);
const tableScrollX = computed(() => {
  const sum = visibleColumns.value.reduce(
    (acc, c) => acc + (Number(c.width) || Number(c.minWidth) || 0),
    0,
  );
  if (!hidden.value.size) return props.scrollX || sum || undefined;
  if (
    sum &&
    visibleColumns.value.every((c) => Number(c.width) || Number(c.minWidth))
  )
    return sum;
  return props.scrollX || undefined;
});
function onTableKey(event) {
  if (
    event.target !== event.currentTarget ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return;
  const scroller = event.currentTarget.querySelector(
    ".aag-native-table-scroll",
  );
  if (!scroller || scroller.scrollWidth <= scroller.clientWidth + 1) return;
  const step = Math.max(80, Math.round(scroller.clientWidth * 0.7));
  const positions = {
    ArrowRight: scroller.scrollLeft + step,
    ArrowLeft: scroller.scrollLeft - step,
    Home: 0,
    End: scroller.scrollWidth,
  };
  if (!Object.hasOwn(positions, event.key)) return;
  event.preventDefault();
  scroller.scrollLeft = positions[event.key];
}
const media = window.matchMedia("(max-width: 639px)");
const mobile = ref(media.matches);
function resize() {
  mobile.value = media.matches;
}
onMounted(() => media.addEventListener("change", resize));
onBeforeUnmount(() => media.removeEventListener("change", resize));
const mobilePagination = computed(
  () =>
    props.pagination && {
      ...(typeof props.pagination === "object" ? props.pagination : {}),
      pageSlot: mobile.value ? 3 : 9,
      prefix: mobile.value ? undefined : props.pagination?.prefix,
    },
);
</script>
<template>
  <NCard
    :title="$slots.header ? undefined : title"
    :bordered="false"
    size="small"
    class="soy-resource-table card-wrapper"
  >
    <template #header
      ><slot name="header">{{ title }}</slot></template
    >
    <template #header-extra>
      <TableHeaderOperation
        :columns="checks"
        :loading="loading"
        @refresh="emit('refresh')"
        @toggle="toggle"
        ><slot name="toolbar"
      /></TableHeaderOperation>
    </template>
    <slot name="before-table" />
    <NDataTable
      :tabindex="mobile && tableScrollX ? 0 : undefined"
      :scrollbar-props="{
        trigger: mobile ? 'none' : 'hover',
        containerClass: 'aag-native-table-scroll',
      }"
      @keydown="onTableKey"
      v-bind="tableAttrs"
      :columns="visibleColumns"
      :data="data"
      size="small"
      :scroll-x="tableScrollX"
      :loading="loading"
      :remote="remote"
      :row-key="rowKey"
      :row-props="rowProps"
      :row-class-name="rowClassName"
      :pagination="mobilePagination"
      @update:page="emit('update:page', $event)"
      @update:page-size="emit('update:pageSize', $event)"
      ><template v-if="$slots.empty" #empty><slot name="empty" /></template
    ></NDataTable>
    <slot name="footer" />
  </NCard>
</template>
<style scoped>
/* card-wrapper = upstream's rd-8px shadow-sm; dynamic table height supports multiple sections. */
.soy-resource-table {
  min-width: 0;
}
.soy-resource-table :deep(.n-card-header__main) {
  min-width: 0;
}
.soy-resource-table :deep(.n-data-table) {
  min-width: 0;
  max-width: 100%;
}
@media (max-width: 639px) {
  .soy-resource-table :deep(.n-card-header) {
    flex-wrap: wrap;
    gap: 8px;
  }
  .soy-resource-table :deep(.n-card-header__main) {
    flex: 1 0 max-content;
    max-width: 100%;
    white-space: nowrap;
  }
  .soy-resource-table :deep(.n-card-header__extra) {
    flex: 0 1 auto;
    max-width: 100%;
    margin-inline-start: auto;
  }
  .soy-resource-table :deep(.n-data-table:focus-visible) {
    outline: 2px solid var(--aag-theme-primary);
    outline-offset: 1px;
  }
}
</style>
