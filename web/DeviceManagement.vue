<script setup>
// The view binds the gateway's existing pairing and device flows to Soybean
// Admin's resource-list shell. Commands stay in the parent and retain their
// existing identity checks, second confirmation and server-side authorization.
import { computed, h, ref, watch, onMounted, onBeforeUnmount } from "vue";
import {
  NButton,
  NCard,
  NDataTable,
  NEmpty,
  NFlex,
  NModal,
  NPagination,
  NTab,
  NTabs,
  NTag,
  NText,
} from "naive-ui";
import ResourceTableCard from "./vendor/soybean-resources/ResourceTableCard.vue";

const props = defineProps({
  tab: { type: String, required: true },
  pending: { type: Array, required: true },
  approved: { type: Array, required: true },
  devices: { type: Array, required: true },
  history: { type: Array, required: true },
  pendingCount: Number,
  trustedPairCount: Number,
  deviceCount: Number,
  limit: Number,
  pairPage: Number,
  pairPageCount: Number,
  devicePage: Number,
  devicePageCount: Number,
  pageSize: Number,
  pairing: { type: Object, required: true },
  busy: Boolean,
  focused: Function,
  status: Function,
  fingerprint: Function,
  formatTime: Function,
  remaining: Function,
  reload: Function,
});
const emit = defineEmits([
  "tab",
  "page",
  "pair-settings",
  "pair-disable",
  "decide",
  "toggle",
  "remove",
]);
const loading = ref(false),
  historyOpen = ref(false);
async function refresh() {
  if (loading.value || props.busy) return;
  loading.value = true;
  try {
    await props.reload();
  } finally {
    loading.value = false;
  }
}
watch(
  () => props.tab,
  () => {
    historyOpen.value = false;
  },
);
const container = ref(null),
  tableWidth = ref(0);
let resizeTable;
onMounted(() => {
  const el = container.value.querySelector(".n-data-table");
  if (!el) return;
  const measure = () => {
    tableWidth.value = Math.floor(el.clientWidth);
  };
  measure();
  resizeTable = new ResizeObserver(measure);
  resizeTable.observe(el);
});
onBeforeUnmount(() => resizeTable?.disconnect());
const compact = computed(() => tableWidth.value > 0 && tableWidth.value < 640);
const isPending = computed(() => props.tab === "pending");
const wrap = (kind, value) => ({ kind, value, uid: kind + ":" + value.id });
const rows = computed(() =>
  isPending.value
    ? props.pending.map((v) => wrap("pending", v))
    : [
        ...props.approved.map((v) => wrap("approved", v)),
        ...props.devices.map((v) => wrap("device", v)),
      ],
);
const historyRows = computed(() =>
  props.history.map((v) => wrap("history", v)),
);
const rowKey = (row) => row.uid;
const rowProps = (row) => ({
  "data-testid":
    (row.kind === "device" ? "device-" : "device-pair-") + row.value.id,
});
const rowClassName = (row) =>
  row.kind === "pending" && props.focused("pair", row.value.id)
    ? "notification-focus"
    : "";

function tag(text, type) {
  return h(NTag, { type, size: "small", bordered: false }, () => text);
}
function action(text, type, testId, run) {
  return h(
    NButton,
    {
      size: "small",
      ghost: !compact.value,
      quaternary: compact.value,
      class: "device-table-action",
      type,
      disabled: props.busy,
      "data-testid": testId,
      onClick: run,
    },
    () => text,
  );
}
const nameCol = {
  key: "name",
  title: "设备名称",
  className: "device-identity-cell",
  width: 154,
  alwaysVisible: true,
  render: (row) => (row.kind === "device" ? row.value.id : row.value.device),
};
const statusCol = {
  key: "status",
  title: "状态",
  className: "device-state-cell",
  width: 152,
  render: (row) =>
    row.kind === "device"
      ? tag(
          row.value.enabled ? "已启用" : "已停用",
          row.value.enabled ? "success" : "default",
        )
      : tag(
          compact.value && row.kind === "pending"
            ? "待审批"
            : compact.value && row.kind === "approved"
              ? "待领取"
              : props.status(row.value)[0],
          props.status(row.value)[1],
        ),
};
const fingerprintCol = {
  key: "fingerprint",
  title: "设备指纹 · 与终端核对",
  width: 248,
  alwaysVisible: true,
  render: (row) =>
    row.kind === "device"
      ? "—"
      : h(
          "code",
          { class: "device-signature", "data-testid": "pair-fingerprint" },
          props.fingerprint(row.value),
        ),
};
const platformCol = {
  key: "platform",
  title: "自报系统 / 架构",
  width: 156,
  render: (row) =>
    [row.value.os, row.value.arch].filter(Boolean).join(" / ") || "—",
};
const timeCol = {
  key: "created",
  title: "申请时间",
  width: 175,
  render: (row) => props.formatTime(row.value.created),
};
const expiryCol = {
  key: "remaining",
  title: "剩余有效期",
  width: 108,
  render: (row) => props.remaining(row.value),
};
const actionsCol = {
  key: "actions",
  title: "操作",
  className: "device-actions-cell",
  width: 136,
  fixed: "right",
  alwaysVisible: true,
  render: ({ kind, value }) =>
    h(NFlex, { size: 6, wrap: false }, () => {
      if (kind === "pending")
        return [
          action("信任", "primary", "pair-allow", () =>
            emit("decide", value, "allow"),
          ),
          action("拒绝", "error", "pair-deny", () =>
            emit("decide", value, "deny"),
          ),
        ];
      if (kind === "approved")
        return [
          action("撤销信任", "error", "pair-revoke", () =>
            emit("decide", value, "revoke"),
          ),
        ];
      return [
        action(
          value.enabled ? "停用" : "启用",
          value.enabled ? "default" : "primary",
          "device-toggle",
          () => emit("toggle", value),
        ),
        ...(!value.enabled
          ? [
              action("移除", "error", "device-remove", () =>
                emit("remove", value),
              ),
            ]
          : []),
      ];
    }),
};
// On phones, reserve the first viewport for all three decision fields;
// details scroll as real columns with the table, not behind a sticky overlay.
const columns = computed(() => {
  const more = isPending.value
    ? [platformCol, fingerprintCol, timeCol, expiryCol]
    : props.approved.length
      ? [
          fingerprintCol,
          {
            ...expiryCol,
            render: (row) =>
              row.kind === "device" ? "—" : props.remaining(row.value),
          },
        ]
      : [];
  if (!compact.value) return [nameCol, statusCol, ...more, actionsCol];
  const state = { ...statusCol, width: 66 };
  const ops = { ...actionsCol, width: 108, fixed: undefined };
  const identity = {
    ...nameCol,
    width: Math.max(62, tableWidth.value - state.width - ops.width - 2),
  };
  return [identity, state, ops, ...more];
});
const historyColumns = [nameCol, statusCol, fingerprintCol, timeCol];
const totalWidth = computed(() =>
  columns.value.reduce((n, c) => n + c.width, 0),
);
const pageKind = computed(() => (isPending.value ? "pair" : "device"));
const pager = computed(() => {
  const pair = isPending.value;
  return (pair ? props.pairPageCount : props.devicePageCount) > 1
    ? {
        page: pair ? props.pairPage : props.devicePage,
        pageCount: pair ? props.pairPageCount : props.devicePageCount,
        pageSize: props.pageSize,
        pageSlot: 3,
        size: "small",
        disabled: props.busy,
        showSizePicker: false,
        showQuickJumper: false,
        "data-testid": pageKind.value + "-pagination",
      }
    : false;
});
</script>

<template>
  <div
    ref="container"
    class="device-resource-page"
    :class="{ 'device-compact': compact }"
  >
    <ResourceTableCard
      title="设备列表"
      :columns="columns"
      :data="rows"
      :row-key="rowKey"
      :row-props="rowProps"
      :row-class-name="rowClassName"
      :table-attrs="{
        id: tab + '-device-panel',
        role: 'tabpanel',
        'aria-labelledby': 'device-state-' + tab,
      }"
      :scroll-x="totalWidth"
      :loading="loading"
      :pagination="pager"
      remote
      :data-testid="isPending ? 'device-pending-list' : 'device-trusted-list'"
      @refresh="refresh"
      @update:page="emit('page', pageKind, $event)"
    >
      <template #toolbar>
        <NButton
          v-if="isPending && history.length"
          size="small"
          @click="historyOpen = true"
          data-testid="device-pair-history"
          >信任记录</NButton
        >
      </template>
      <template #before-table>
        <NTabs
          type="line"
          size="small"
          :value="tab"
          role="tablist"
          aria-label="设备状态"
          data-testid="device-tabs"
          class="device-state-tabs"
          @update:value="emit('tab', $event)"
        >
          <NTab
            v-for="item in [
              ['pending', '待审批', pendingCount],
              ['trusted', '已信任', trustedPairCount + deviceCount],
            ]"
            :key="item[0]"
            :id="'device-state-' + item[0]"
            :name="item[0]"
            role="tab"
            tabindex="0"
            :aria-selected="tab === item[0]"
            :data-testid="'device-tab-' + item[0]"
            :aria-controls="item[0] + '-device-panel'"
            @keydown.enter.prevent="emit('tab', item[0])"
            @keydown.space.prevent="emit('tab', item[0])"
          >
            {{ item[1] }} ·
            <span
              :data-testid="
                item[0] === 'pending' ? 'device-pending-badge' : undefined
              "
              >{{ item[2] }}</span
            >
          </NTab>
        </NTabs>
      </template>
      <template #empty>
        <NEmpty
          :description="isPending ? '暂无设备信任申请' : '还没有已信任的设备'"
        >
          <template #extra>{{
            isPending
              ? "在设备上通过 CLI 提交申请后，在这里核对指纹。"
              : "批准设备身份后，可在这里查看登记状态。"
          }}</template>
        </NEmpty>
      </template>
      <template #footer>
        <NText v-if="!isPending" depth="3" data-testid="device-capacity"
          >已登记设备总数：{{ deviceCount }} · 待领取：{{
            trustedPairCount
          }}</NText
        >
        <NFlex v-if="!isPending && pairPageCount > 1" align="center">
          <NText>等待领取的设备</NText>
          <NPagination
            :page="pairPage"
            :page-count="pairPageCount"
            :page-size="pageSize"
            :page-slot="3"
            size="small"
            :disabled="busy"
            data-testid="pair-pagination"
            @update:page="emit('page', 'pair', $event)"
          />
        </NFlex>
      </template>
    </ResourceTableCard>

    <NCard
      :bordered="false"
      size="small"
      class="card-wrapper"
      title="设备接入设置"
    >
      <NFlex align="center" :size="[12, 8]">
        <NText>匹配码</NText>
        <NTag
          size="small"
          :type="pairing.enabled ? 'success' : 'default'"
          :bordered="false"
          data-testid="pairing-status"
          >{{ pairing.enabled ? "已启用" : "未启用" }}</NTag
        >
        <NButton
          size="small"
          ghost
          type="primary"
          :disabled="busy"
          data-testid="pair-settings"
          @click="emit('pair-settings')"
          >{{ pairing.enabled ? "更换匹配码" : "设置匹配码" }}</NButton
        >
        <NButton
          v-if="pairing.enabled"
          size="small"
          ghost
          type="error"
          :disabled="busy"
          data-testid="pair-disable"
          @click="emit('pair-disable')"
          >关闭</NButton
        >
      </NFlex>
      <NFlex class="device-admission-note" :size="[10, 4]">
        <NText depth="3" data-testid="pending-device-capacity"
          >待审批 {{ pendingCount }} / {{ limit }}</NText
        >
        <NText depth="3"
          >匹配码只允许申请登记，信任设备不会授予操作权限。</NText
        >
        <NText v-if="pairing.updated" depth="3"
          >最近更新 {{ formatTime(pairing.updated) }}</NText
        >
      </NFlex>
    </NCard>
    <NModal
      v-if="historyOpen"
      v-model:show="historyOpen"
      preset="card"
      title="近期设备信任记录"
      class="device-history-modal"
      :bordered="false"
      :mask-closable="true"
    >
      <NDataTable
        size="small"
        :bordered="false"
        :columns="historyColumns"
        :data="historyRows"
        :row-key="rowKey"
        :scroll-x="729"
        :pagination="{ pageSize: 10, pageSlot: 3 }"
      />
    </NModal>
  </div>
</template>

<style scoped>
.device-resource-page {
  display: grid;
  min-width: 0;
  gap: 16px;
}
.device-resource-page > * {
  min-width: 0;
}
.device-state-tabs {
  margin-bottom: 12px;
}
.device-admission-note {
  margin-top: 10px;
  font-size: 13px;
}
.device-compact :deep(.device-identity-cell),
.device-compact :deep(.device-state-cell),
.device-compact :deep(.device-actions-cell) {
  padding-inline: 6px;
}
.device-compact :deep(.device-identity-cell) {
  overflow-wrap: anywhere;
}
.device-compact :deep(.device-table-action) {
  min-width: 43px;
  min-height: 40px;
  padding-inline: 2px;
}
:deep(.device-signature) {
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: 12px;
}
:deep(tr.notification-focus > td) {
  background-color: var(--n-td-color-hover);
}
</style>
<style>
.device-history-modal {
  width: min(860px, calc(100% - 24px));
}
</style>
