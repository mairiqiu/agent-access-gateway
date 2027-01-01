<script setup lang="ts">
import { computed, h, ref } from "vue";
import { NInput, NText } from "naive-ui";
import ResourceTableCard from "../../vendor/soybean-resources/ResourceTableCard.vue";
import { humanTime, type Audit } from "../models";
const props = defineProps<{ rows: readonly Audit[]; busy: boolean }>();
const emit = defineEmits<{ refresh: [] }>();
const q = ref("");
const filtered = computed(() => {
  const word = q.value.trim().toLowerCase();
  return props.rows.filter(
    (row) =>
      !word ||
      [
        row.kind,
        row.subject,
        row.detail,
        row.deviceId,
        row.agentId,
        row.sessionId,
        row.resourceId,
        row.mode,
        row.action,
      ].some((s) => s?.toLowerCase().includes(word)),
  );
});
const columns = [
  {
    key: "kind",
    title: "事件",
    width: 160,
    alwaysVisible: true,
    ellipsis: { tooltip: true },
  },
  {
    key: "at",
    title: "发生时间",
    width: 175,
    alwaysVisible: true,
    render: (row: Audit) => humanTime(row.at),
  },
  { key: "subject", title: "对象", width: 180, ellipsis: { tooltip: true } },
  {
    key: "detail",
    title: "详情",
    width: 280,
    render: (row: Audit) =>
      h(NText, { depth: 2 }, { default: () => row.detail || "—" }),
  },
  {
    key: "deviceId",
    title: "设备 ID",
    width: 210,
    ellipsis: { tooltip: true },
    render: (r: Audit) => r.deviceId || "—",
  },
  {
    key: "agentId",
    title: "Agent ID",
    width: 210,
    ellipsis: { tooltip: true },
    render: (r: Audit) => r.agentId || "—",
  },
  {
    key: "sessionId",
    title: "会话 ID",
    width: 210,
    ellipsis: { tooltip: true },
    render: (r: Audit) => r.sessionId || "—",
  },
  {
    key: "resourceId",
    title: "资源 ID",
    width: 210,
    ellipsis: { tooltip: true },
    render: (r: Audit) => r.resourceId || "—",
  },
  {
    key: "scope",
    title: "模式 / 动作",
    width: 160,
    ellipsis: { tooltip: true },
    render: (r: Audit) => [r.mode, r.action].filter(Boolean).join(" · ") || "—",
  },
];
</script>
<template>
  <ResourceTableCard
    title="审计记录"
    :columns="columns"
    :data="filtered"
    :loading="busy"
    :pagination="{
      defaultPageSize: 25,
      pageSizes: [25, 50, 100],
      showSizePicker: true,
    }"
    @refresh="emit('refresh')"
  >
    <template #toolbar
      ><NInput
        v-model:value="q"
        size="small"
        clearable
        placeholder="搜索已加载记录"
        aria-label="搜索审计记录"
    /></template>
  </ResourceTableCard>
</template>
