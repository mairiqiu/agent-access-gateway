<script setup>
import { computed, h } from "vue";
import { NAlert, NButton, NEmpty, NSpace, NTag, NText } from "naive-ui";
import ResourceTableCard from "./vendor/soybean-resources/ResourceTableCard.vue";
import CardData from "./vendor/soybean-resources/CardData.vue";
const props = defineProps({
  page: { type: String, required: true },
  pending: Array,
  history: Array,
  agents: Array,
  audit: Array,
  stats: Array,
  glyph: Function,
  formatTime: Function,
  actionLabel: Function,
  grantStatus: Function,
  remainingText: Function,
  focused: Function,
  live: Function,
  usable: Function,
  busy: Boolean,
  logoutBusy: Boolean,
});
const emit = defineEmits(["refresh", "grant", "agent-toggle", "agent-add"]);
const clipped = { tooltip: true };
const cap = {
  defaultPageSize: 25,
  pageSizes: [25, 50, 100],
  showSizePicker: true,
};
const key = (row) => row.id;
const seq = (row) => row.seq;
const rowAttrs =
  (name, field = "id") =>
  (row) => ({ "data-testid": name + row[field] });
const grantAttrs = rowAttrs("grant-");
const agentAttrs = rowAttrs("agent-");
const auditAttrs = rowAttrs("audit-", "seq");
const focusedRow = (row) =>
  props.focused("grant", row.id) ? "notification-focus" : "";
function badge(label, type) {
  return h(
    NTag,
    { size: "small", bordered: false, type },
    { default: () => label },
  );
}
function action(label, testid, type, disabled, run) {
  return h(
    NButton,
    {
      size: "small",
      ghost: true,
      type,
      disabled,
      "data-testid": testid,
      onClick: run,
    },
    { default: () => label },
  );
}
function wrap(items) {
  return h(
    NSpace,
    { align: "center", size: 8, wrap: false },
    { default: () => items },
  );
}
function makeGrantColumns(pending) {
  return [
    {
      key: "agent",
      title: "Agent",
      width: 128,
      alwaysVisible: true,
      ellipsis: clipped,
    },
    {
      key: "device",
      title: "目标设备",
      width: 131,
      alwaysVisible: true,
      ellipsis: clipped,
    },
    {
      key: "action",
      title: "申请操作",
      width: 133,
      alwaysVisible: true,
      render: (row) => props.actionLabel(row.action),
    },
    {
      key: "state",
      title: "状态",
      width: 142,
      render: (row) => {
        if (pending && !props.usable(row))
          return badge("设备或身份不可用", "warning");
        const [label, type] = props.grantStatus(row);
        return badge(label, type);
      },
    },
    {
      key: "created",
      title: "申请时间",
      width: 173,
      render: (row) => props.formatTime(row.created),
    },
    {
      key: "remaining",
      title: "剩余有效期",
      width: 122,
      render: (row) =>
        pending || (row.state === "allowed" && props.live(row))
          ? props.remainingText(row)
          : "—",
    },
    ...(!pending
      ? [
          {
            key: "result",
            title: "结果",
            width: 128,
            ellipsis: clipped,
            render: (row) => row.result || "—",
          },
        ]
      : []),
    {
      key: "operate",
      title: "操作",
      width: pending ? 126 : 83,
      fixed: "right",
      alwaysVisible: true,
      render: (row) => {
        if (pending)
          return wrap([
            action(
              "批准",
              "grant-allow",
              "primary",
              props.busy || props.logoutBusy || !props.usable(row),
              () => emit("grant", row, "allow"),
            ),
            action(
              "拒绝",
              "grant-deny",
              "error",
              props.busy || props.logoutBusy,
              () => emit("grant", row, "deny"),
            ),
          ]);
        return row.state === "allowed" && props.live(row)
          ? action(
              "撤销",
              "grant-revoke",
              "error",
              props.busy || props.logoutBusy,
              () => emit("grant", row, "revoke"),
            )
          : "—";
      },
    },
  ];
}
const pendingColumns = makeGrantColumns(true);
const historyColumns = makeGrantColumns(false);
const agentColumns = [
  {
    key: "id",
    title: "Agent 身份",
    width: 158,
    alwaysVisible: true,
    ellipsis: clipped,
  },
  {
    key: "enabled",
    title: "状态",
    width: 106,
    render: (row) =>
      row.enabled ? badge("已启用", "success") : badge("已停用", "default"),
  },
  {
    key: "pub",
    title: "SSH 公钥",
    width: 375,
    render: (row) =>
      h(
        "code",
        { style: { overflowWrap: "anywhere", userSelect: "all" } },
        "ssh-ed25519 " + row.pub,
      ),
  },
  {
    key: "operate",
    title: "操作",
    width: 80,
    fixed: "right",
    alwaysVisible: true,
    render: (row) =>
      action(
        row.enabled ? "停用" : "启用",
        "agent-toggle",
        row.enabled ? "error" : "primary",
        props.busy || props.logoutBusy,
        () => emit("agent-toggle", row),
      ),
  },
];
const auditColumns = [
  {
    key: "kind",
    title: "事件",
    width: 157,
    alwaysVisible: true,
    ellipsis: clipped,
  },
  { key: "subject", title: "对象", width: 177, ellipsis: clipped },
  {
    key: "detail",
    title: "详情",
    width: 286,
    render: (row) => h(NText, null, { default: () => row.detail || "—" }),
  },
  {
    key: "at",
    title: "发生时间",
    width: 178,
    render: (row) => props.formatTime(row.at),
  },
];
const loading = computed(() => props.busy || props.logoutBusy);
</script>
<template>
  <div
    v-if="page === 'approvals'"
    class="resource-stack flex-col-stretch gap-16px"
  >
    <CardData :stats="stats" :glyph="glyph" />
    <ResourceTableCard
      title="待审批"
      :columns="pendingColumns"
      :data="pending"
      :row-key="key"
      :row-props="grantAttrs"
      :row-class-name="focusedRow"
      :loading="loading"
      @refresh="emit('refresh')"
    >
      <template #header
        >待审批
        <NTag type="warning" size="small" :bordered="false"
          >{{ pending.length }} 项</NTag
        ></template
      >
      <template #empty><NEmpty description="目前没有待审批请求" /></template>
    </ResourceTableCard>
    <ResourceTableCard
      title="近期许可与历史"
      :columns="historyColumns"
      :data="history"
      :row-key="key"
      :row-props="grantAttrs"
      :pagination="history.length > 25 ? cap : false"
      :loading="loading"
      @refresh="emit('refresh')"
    >
      <template #empty><NEmpty description="暂无历史记录" /></template>
    </ResourceTableCard>
    <NAlert type="info" :show-icon="false"
      >撤销后不能发起新的认证或执行一次性动作，已建立的 SSH
      会话不会被中断。</NAlert
    >
  </div>
  <ResourceTableCard
    v-else-if="page === 'agents'"
    title="Agent 身份"
    :columns="agentColumns"
    :data="agents"
    :row-key="key"
    :row-props="agentAttrs"
    :pagination="agents.length > 25 ? cap : false"
    :loading="loading"
    @refresh="emit('refresh')"
  >
    <template #toolbar
      ><NButton
        size="small"
        ghost
        type="primary"
        :disabled="logoutBusy"
        data-testid="agent-add"
        @click="emit('agent-add')"
      >
        <template #icon><component :is="() => glyph('plus')" /></template>登记
        Agent
      </NButton></template
    >
    <template #empty
      ><NEmpty description="还没有登记 Agent"
        ><template #extra
          >添加 Agent 的 OpenSSH Ed25519 公钥后，即可发起授权申请。</template
        ></NEmpty
      ></template
    >
  </ResourceTableCard>
  <ResourceTableCard
    v-else
    title="近期审计"
    :columns="auditColumns"
    :data="audit"
    :row-key="seq"
    :row-props="auditAttrs"
    :pagination="audit.length > 25 ? cap : false"
    :loading="loading"
    @refresh="emit('refresh')"
  >
    <template #header
      >近期审计
      <NTag size="small" :bordered="false"
        >最近 {{ audit.length }} 条</NTag
      ></template
    >
    <template #empty><NEmpty description="暂无审计事件" /></template>
  </ResourceTableCard>
</template>
<style scoped>
.resource-stack {
  min-width: 0;
}
</style>
