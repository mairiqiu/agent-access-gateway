<script setup>
// Uses the existing official Soybean CRUD table/header adapter. All decisions
// are intents; the authenticated parent confirms and submits them to the hub.
import { computed, h, ref, watch, onMounted, onBeforeUnmount } from "vue";
import {
  NAlert,
  NButton,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NForm,
  NFormItem,
  NInputNumber,
  NModal,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSpace,
  NTab,
  NTabs,
  NTag,
} from "naive-ui";
import ResourceTableCard from "../../vendor/soybean-resources/ResourceTableCard.vue";

const props = defineProps({
  requests: { type: Array, default: () => [] },
  policies: { type: Array, default: () => [] },
  eligibleCommandResources: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] },
  devices: { type: Array, default: () => [] },
  busy: Boolean,
  focusId: { type: String, default: null },
});
const emit = defineEmits(["refresh", "intent"]);
const tab = ref("requests");
const requestTab = ref("pending");
const now = ref(Date.now());
const media = window.matchMedia("(max-width: 639px)");
const compact = ref(media.matches);
function resize() {
  compact.value = media.matches;
}
let clock;
onMounted(() => {
  media.addEventListener("change", resize);
  clock = window.setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => {
  media.removeEventListener("change", resize);
  window.clearInterval(clock);
});

const states = {
  pending: ["待审批", "warning"],
  approved: ["已批准", "success"],
  denied: ["已拒绝", "error"],
  rejected: ["已拒绝", "error"],
  consumed: ["已使用", "default"],
  expired: ["已过期", "default"],
  revoked: ["已撤销", "default"],
  failed: ["申请失败", "error"],
};
const policyStates = {
  deny: ["拒绝", "error"],
  approve: ["逐次审批", "warning"],
  allow: ["自动允许 · 不受支持", "error"],
};
const knownText = (x) => typeof x === "string" && x.trim().length > 0;
const exactId = (x) => knownText(x) && x === x.trim() && !/[?*\0]/.test(x);
const display = (x) => (knownText(x) ? x : "未知");
const own = (obj, key) => Object.hasOwn(obj, key);
const hasRevision = (row) => row.revision !== undefined;
const validRevision = (row) =>
  !hasRevision(row) ||
  knownText(row.revision) ||
  (Number.isSafeInteger(row.revision) && row.revision >= 0);
function millis(value) {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{10,13}$/.test(value)
        ? Number(value)
        : NaN;
  const t = Number.isFinite(number)
    ? number < 1e12
      ? number * 1000
      : number
    : typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
      ? Date.parse(value)
      : NaN;
  return Number.isFinite(t) && t > 0 && t <= 8.64e15 ? t : NaN;
}
function time(value) {
  const t = millis(value);
  return Number.isFinite(t)
    ? new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "medium",
        timeStyle: "medium",
        hour12: false,
      }).format(new Date(t))
    : "未知";
}
function stateOf(row) {
  if (!own(states, row.state)) return "unknown";
  if (row.state === "pending" || row.state === "approved") {
    const expiry = millis(row.expiresAt);
    if (!Number.isFinite(expiry)) return "unknown";
    if (expiry <= Math.max(now.value, Date.now())) return "expired";
  }
  return row.state;
}
const isPending = (row) => stateOf(row) === "pending";
const requestOrder = (a, b) =>
  (millis(b.requestedAt) || 0) - (millis(a.requestedAt) || 0);
const pending = computed(() =>
  props.requests.filter(isPending).slice().sort(requestOrder),
);
const history = computed(() =>
  props.requests
    .filter((row) => !isPending(row))
    .slice()
    .sort(requestOrder),
);
const shownRequests = computed(() =>
  requestTab.value === "pending" ? pending.value : history.value,
);
const rowIdentity = (row) =>
  exactId(row.id) &&
  exactId(row.agentId) &&
  exactId(row.deviceId) &&
  validRevision(row);
function goodParameters(value) {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    Object.values(value).every(
      (x) =>
        typeof x === "string" ||
        typeof x === "boolean" ||
        (typeof x === "number" && Number.isFinite(x)),
    )
  );
}
const fixedAction = (value) => value === "fixture-stat";
function verifiedCommand(row) {
  const args = row?.parameters;
  return (
    row?.verifiedAction === true &&
    fixedAction(row.actionId ?? row.action) &&
    goodParameters(args) &&
    Object.keys(args).length === 1 &&
    own(args, "target") &&
    args.target === "host-private-marker"
  );
}
const kindOf = (row) => row.kind ?? "command";
const actionOf = (row) => row.actionId ?? row.action;
const pathOf = (row) => row.path ?? row.resourcePath;
const parametersOf = (row) => row.parameters;
function activeIdentity(row) {
  return (
    unique(props.agents, row.agentId)?.enabled === true &&
    unique(props.devices, row.deviceId)?.enabled === true
  );
}
function validScope(row) {
  if (!rowIdentity(row) || !activeIdentity(row)) return false;
  if (row.kind !== undefined && !exactId(row.resourceId)) return false;
  if (kindOf(row) === "directory")
    return (
      knownText(pathOf(row)) &&
      ["ro", "rw"].includes(row.mode) &&
      /^(?:\/|[A-Za-z]:[\\/])/.test(pathOf(row)) &&
      !/[?*\0]/.test(pathOf(row)) &&
      !pathOf(row).split(/[\\/]/).includes("..")
    );
  return (
    kindOf(row) === "command" && verifiedCommand(row) && row.mode === "once"
  );
}
function scopeText(row) {
  return kindOf(row) === "directory"
    ? display(pathOf(row))
    : display(actionOf(row) ?? row.resourceId);
}
function kindLabel(row) {
  return kindOf(row) === "directory"
    ? "目录"
    : kindOf(row) === "command"
      ? "命令"
      : "未知";
}
function modeLabel(row) {
  return { ro: "只读", rw: "读写", once: "单次" }[row.mode] ?? "未知";
}
function badge(label, type) {
  return h(NTag, { size: "small", bordered: false, type }, () => label);
}
// The hub has authenticated the signed ACK before normalizing hostOutcome.
// A consumed permit alone proves only claim/issuance, never execution. Ignore
// outcome data on unrelated states or resource types, and reject malformed UTC
// or offset timestamps instead of inventing an execution result.
function validOutcomeTime(value) {
  if (typeof value !== "string") return false;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1] &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    Number.isFinite(millis(value))
  );
}
function hostAck(row) {
  if (
    kindOf(row) !== "command" ||
    stateOf(row) !== "consumed" ||
    !["completed", "failed"].includes(row.hostOutcome) ||
    !validOutcomeTime(row.outcomeAt)
  )
    return null;
  return { outcome: row.hostOutcome, at: row.outcomeAt };
}
function requestStateLabel(row) {
  const state = stateOf(row);
  if (kindOf(row) === "command" && state === "consumed") {
    const ack = hostAck(row);
    if (ack?.outcome === "completed") return ["主机报告完成", "success"];
    if (ack?.outcome === "failed") return ["主机报告失败", "error"];
    return ["已领取 · 结果未确认", "warning"];
  }
  return states[state] ?? ["未知 · 不可授权", "error"];
}
const requestBadge = (row) => {
  const [label, type] = requestStateLabel(row);
  return h(
    NTag,
    {
      key: type,
      size: "small",
      bordered: false,
      type,
      class: "priv-request-state",
      "data-testid": "priv-request-status-" + row.id,
    },
    () => label,
  );
};
function policyStatus(row) {
  return row.status === "disabled" || row.enabled === false
    ? "disabled"
    : row.status === "enabled"
      ? "enabled"
      : "unknown";
}
function policyStateLabel(row) {
  if (policyStatus(row) === "disabled") return "已停用";
  if (policyStatus(row) !== "enabled") return "未知 · 默认拒绝";
  return "已启用";
}
const policyBadge = (row) =>
  badge(
    ...(policyStatus(row) === "disabled"
      ? ["已停用", "default"]
      : policyStatus(row) !== "enabled"
        ? ["未知 · 默认拒绝", "error"]
        : own(policyStates, row.decision)
          ? policyStates[row.decision]
          : ["未知 · 默认拒绝", "error"]),
  );
// A detail dialog always describes a fixed snapshot. If that record changes
// behind the dialog, do not silently approve a different operation.
const selected = ref(null);
function unique(rows, id) {
  if (!exactId(id)) return null;
  const matches = rows.filter((row) => row.id === id);
  return matches.length === 1 ? matches[0] : null;
}
function canonicalValue(x) {
  if (!goodParameters(x)) return null;
  return Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
function signature(row) {
  return JSON.stringify([
    row.id,
    row.revision,
    row.state,
    row.status,
    row.enabled,
    row.decision,
    row.agentId,
    row.deviceId,
    row.sessionId,
    row.resourceId,
    row.kind,
    row.mode,
    row.verifiedAction,
    actionOf(row),
    pathOf(row),
    canonicalValue(parametersOf(row)),
    row.description,
    row.reason,
    row.requestedAt,
    row.expiresAt,
    row.hostOutcome,
    row.outcomeAt,
    row.ttlSeconds,
    row.maxTtlSeconds,
  ]);
}
function openDetails(type, row, readOnly = false) {
  const list = type === "request" ? props.requests : props.policies;
  if (!unique(list, row.id)) return;
  selected.value = { type, id: row.id, signature: signature(row), readOnly };
}
// Authenticated notification links locate a request and open its read-only
// details; no choice is inferred from notification navigation. Remember this
// focus so refreshing state or closing the modal does not reopen it.
let handledFocus = null;
watch(
  [() => props.focusId, () => unique(props.requests, props.focusId)],
  ([id, row]) => {
    if (!id) {
      handledFocus = null;
      return;
    }
    if (id === handledFocus || !row) return;
    handledFocus = id;
    tab.value = "requests";
    requestTab.value = isPending(row) ? "pending" : "history";
    openDetails("request", row, true);
  },
  { immediate: true },
);
const liveRow = computed(() => {
  if (!selected.value) return null;
  return unique(
    selected.value.type === "request" ? props.requests : props.policies,
    selected.value.id,
  );
});
const stale = computed(
  () =>
    !liveRow.value || signature(liveRow.value) !== selected.value?.signature,
);
function closeDetails() {
  selected.value = null;
}
function requestIntent(decision) {
  if (selected.value?.type !== "request" || selected.value.readOnly) return;
  const row = liveRow.value;
  if (props.busy || stale.value || !row || !rowIdentity(row)) return;
  const state = stateOf(row);
  if (
    !(
      (decision === "approve" && state === "pending" && validScope(row)) ||
      (decision === "reject" && state === "pending") ||
      (decision === "revoke" && state === "approved")
    )
  )
    return;
  const payload = { kind: "privilege_decision", id: row.id, decision };
  if (hasRevision(row)) payload.revision = row.revision;
  closeDetails();
  emit("intent", payload);
}
function deletePolicy() {
  if (selected.value?.type !== "policy" || selected.value.readOnly) return;
  const row = liveRow.value;
  if (
    props.busy ||
    stale.value ||
    !row ||
    !exactId(row.id) ||
    policyStatus(row) !== "enabled"
  )
    return;
  closeDetails();
  emit("intent", { kind: "policy_delete", id: row.id });
}

function detailColumn(type) {
  return {
    key: "details",
    title: "操作",
    width: 80,
    fixed: "right",
    alwaysVisible: true,
    render: (row) =>
      h(
        NButton,
        {
          size: "small",
          quaternary: true,
          type: "primary",
          disabled: !unique(
            type === "request" ? props.requests : props.policies,
            row.id,
          ),
          class: "priv-table-detail",
          "data-testid": "priv-" + type + "-details-" + row.id,
          "aria-label":
            "查看" + (type === "request" ? "申请" : "策略") + row.id,
          onClick: () => openDetails(type, row),
        },
        () => "详情",
      ),
  };
}
function identityLabel(rows, id) {
  const row = unique(rows, id);
  if (!row) return null;
  return knownText(row.name)
    ? row.name
    : knownText(row.label)
      ? row.label
      : "未命名";
}
function identityCell(rows, id) {
  const label = identityLabel(rows, id);
  return h(
    "span",
    { title: label ? label + " · ID: " + id : "未知 · ID: " + display(id) },
    label ?? "未知 · " + display(id),
  );
}
const ellipsis = { tooltip: true };
const identityColumns = [
  {
    key: "agentId",
    title: "Agent",
    width: 150,
    ellipsis,
    render: (row) => identityCell(props.agents, row.agentId),
  },
  {
    key: "deviceId",
    title: "设备",
    width: 150,
    ellipsis,
    render: (row) => identityCell(props.devices, row.deviceId),
  },
  {
    key: "scope",
    title: "固定资源 / 动作",
    width: 180,
    ellipsis,
    alwaysVisible: true,
    render: scopeText,
  },
];
const requestColumns = [
  ...identityColumns,
  {
    key: "state",
    title: "状态",
    width: 160,
    alwaysVisible: true,
    render: requestBadge,
  },
  {
    key: "requestedAt",
    title: "申请时间",
    width: 175,
    render: (row) => time(row.requestedAt),
  },
  {
    key: "expiresAt",
    title: "有效期限",
    width: 175,
    render: (row) => time(row.expiresAt),
  },
  detailColumn("request"),
];
const policyColumns = [
  ...identityColumns,
  {
    key: "decision",
    title: "决策",
    width: 105,
    alwaysVisible: true,
    render: policyBadge,
  },
  {
    key: "ttl",
    title: "最长授权（秒）",
    width: 145,
    render: (row) => {
      const ttl = row.maxTtlSeconds ?? row.ttlSeconds;
      return Number.isSafeInteger(ttl) && ttl > 0 ? String(ttl) : "未知";
    },
  },
  detailColumn("policy"),
];
function responsiveColumns(cols, statusKey) {
  if (!compact.value) return cols;
  const narrow = (key, width) => ({
    ...cols.find((col) => col.key === key),
    width,
    fixed: undefined,
    ...(key === "scope" && { title: "资源 / 动作" }),
  });
  return [
    narrow("scope", 104),
    narrow(statusKey, 83),
    narrow("details", 69),
    ...cols.filter((col) => !["scope", statusKey, "details"].includes(col.key)),
  ];
}
const responsiveRequestColumns = computed(() =>
  responsiveColumns(requestColumns, "state"),
);
const responsivePolicyColumns = computed(() =>
  responsiveColumns(policyColumns, "decision"),
);
const pager = {
  defaultPageSize: 25,
  showSizePicker: true,
  pageSizes: [25, 50, 100],
};
const requestRowProps = (row) => ({ "data-testid": "priv-request-" + row.id });
const policyRowProps = (row) => ({ "data-testid": "priv-policy-" + row.id });
const widthOf = (cols) => cols.reduce((total, c) => total + c.width, 0);

// No free-form action / shell / path / argument input: creation binds a
// registered command resource to exactly one enrolled device and one Agent.
const createOpen = ref(false);
const agentId = ref(null);
const deviceId = ref(null);
const resourceId = ref(null);
const decision = ref("deny");
const maxTtlSeconds = ref(null);
const notDisabled = (row) => row.enabled !== false && row.enabled !== 0;
const options = (rows) =>
  rows
    .filter(
      (row) => exactId(row.id) && notDisabled(row) && unique(rows, row.id),
    )
    .map((row) => ({ label: row.name || row.label || row.id, value: row.id }));
const agentOptions = computed(() =>
  options(props.agents).filter(
    (opt) => unique(props.agents, opt.value)?.enabled === true,
  ),
);
const deviceOptions = computed(() =>
  options(props.devices).filter(
    (opt) => unique(props.devices, opt.value)?.enabled === true,
  ),
);
const commandResources = computed(() =>
  props.eligibleCommandResources.filter(
    (row) =>
      exactId(row.id) &&
      row.deviceId === deviceId.value &&
      notDisabled(row) &&
      (row.kind === undefined || row.kind === "command") &&
      fixedAction(row.action ?? row.actionId) &&
      unique(props.eligibleCommandResources, row.id),
  ),
);
const resourceOptions = computed(() => options(commandResources.value));
const resource = computed(() =>
  unique(commandResources.value, resourceId.value),
);
const maxTtl = computed(() => {
  const n = resource.value?.maxTtlSeconds ?? resource.value?.ttlSeconds;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
});
const hasFixedParameters = computed(() => verifiedCommand(resource.value));
watch(deviceId, () => {
  resourceId.value = null;
  decision.value = "deny";
  maxTtlSeconds.value = null;
});
watch(resourceId, () => {
  decision.value = "deny";
  maxTtlSeconds.value = maxTtl.value;
});
watch(hasFixedParameters, (verified) => {
  if (!verified && decision.value === "approve") decision.value = "deny";
});
const canCreate = computed(
  () =>
    !props.busy &&
    agentOptions.value.some((opt) => opt.value === agentId.value) &&
    deviceOptions.value.some((opt) => opt.value === deviceId.value) &&
    resource.value !== null &&
    maxTtl.value !== null &&
    Number.isSafeInteger(maxTtlSeconds.value) &&
    maxTtlSeconds.value > 0 &&
    maxTtlSeconds.value <= maxTtl.value &&
    (decision.value === "deny" ||
      (decision.value === "approve" && hasFixedParameters.value)),
);
function openCreate() {
  agentId.value = null;
  deviceId.value = null;
  resourceId.value = null;
  decision.value = "deny";
  maxTtlSeconds.value = null;
  createOpen.value = true;
}
function createPolicy() {
  if (!canCreate.value) return;
  createOpen.value = false;
  emit("intent", {
    kind: "policy_add",
    agentId: agentId.value,
    deviceId: deviceId.value,
    resourceId: resourceId.value,
    decision: decision.value,
    maxTtlSeconds: maxTtlSeconds.value,
  });
}
function paramsText(value) {
  if (!goodParameters(value)) return "未知，未提供精确参数";
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
</script>

<template>
  <div class="privilege-view">
    <NAlert type="info" :show-icon="true">
      默认拒绝。命令策略仅支持拒绝或逐次审批，不支持自动允许。未匹配、状态未知或已过期的权限不放行。
    </NAlert>
    <NTabs
      v-model:value="tab"
      type="line"
      data-testid="privilege-tabs"
      aria-label="特权管理"
    >
      <NTab name="requests" data-testid="privilege-tab-requests">申请</NTab>
      <NTab name="policies" data-testid="privilege-tab-policies">策略</NTab>
    </NTabs>
    <ResourceTableCard
      v-if="tab === 'requests'"
      title="特权申请"
      :columns="responsiveRequestColumns"
      :data="shownRequests"
      :row-props="requestRowProps"
      :scroll-x="widthOf(responsiveRequestColumns)"
      :loading="busy"
      :pagination="pager"
      data-testid="privilege-request-table"
      @refresh="emit('refresh')"
    >
      <template #before-table>
        <NTabs
          v-model:value="requestTab"
          type="line"
          size="small"
          aria-label="申请状态"
          class="privilege-subtabs"
        >
          <NTab name="pending" data-testid="privilege-pending"
            >待审批（{{ pending.length }}）</NTab
          >
          <NTab name="history" data-testid="privilege-history"
            >历史记录（{{ history.length }}）</NTab
          >
        </NTabs>
      </template>
      <template #empty>
        <NEmpty
          :description="
            requestTab === 'pending' ? '没有待审批申请' : '没有历史记录'
          "
        />
      </template>
    </ResourceTableCard>
    <ResourceTableCard
      v-else
      title="特权策略"
      :columns="responsivePolicyColumns"
      :data="policies"
      :row-props="policyRowProps"
      :scroll-x="widthOf(responsivePolicyColumns)"
      :loading="busy"
      :pagination="pager"
      data-testid="privilege-policy-table"
      @refresh="emit('refresh')"
    >
      <template #toolbar>
        <NButton
          ghost
          size="small"
          type="primary"
          :disabled="busy"
          data-testid="privilege-policy-add"
          @click="openCreate"
          >新增策略</NButton
        >
      </template>
      <template #empty>
        <NEmpty description="没有策略，默认拒绝" />
      </template>
    </ResourceTableCard>

    <NModal
      :show="!!selected"
      preset="card"
      :title="selected?.type === 'request' ? '申请详情' : '策略详情'"
      class="priv-detail-modal"
      :mask-closable="false"
      @update:show="(show) => !show && closeDetails()"
    >
      <NAlert
        v-if="selected?.readOnly"
        type="info"
        class="priv-warning"
        data-testid="privilege-focused-request"
      >
        通知链接仅定位并查看申请。如需审批，请关闭详情，从申请列表主动打开对应记录。
      </NAlert>
      <NAlert v-if="stale" type="warning"
        >记录已变化或不存在。请关闭详情并刷新列表后再核对。</NAlert
      >
      <template v-else-if="liveRow">
        <NDescriptions
          bordered
          label-placement="top"
          :column="1"
          size="small"
          data-testid="privilege-details"
        >
          <NDescriptionsItem
            :label="selected.type === 'request' ? '申请 ID' : '策略 ID'"
            >{{ liveRow.id }}</NDescriptionsItem
          >
          <NDescriptionsItem label="Agent">
            <div class="priv-identity-name">
              {{ identityLabel(agents, liveRow.agentId) ?? "未知 Agent" }}
            </div>
            <code class="priv-identity-id" data-testid="privilege-agent-id"
              >ID: {{ display(liveRow.agentId) }}</code
            >
          </NDescriptionsItem>
          <NDescriptionsItem label="设备">
            <div class="priv-identity-name">
              {{ identityLabel(devices, liveRow.deviceId) ?? "未知设备" }}
            </div>
            <code class="priv-identity-id" data-testid="privilege-device-id"
              >ID: {{ display(liveRow.deviceId) }}</code
            >
          </NDescriptionsItem>
          <NDescriptionsItem v-if="liveRow.sessionId" label="会话 ID">{{
            liveRow.sessionId
          }}</NDescriptionsItem>
          <NDescriptionsItem label="资源 ID">{{
            display(liveRow.resourceId)
          }}</NDescriptionsItem>
          <NDescriptionsItem label="资源类型"
            >{{ kindLabel(liveRow)
            }}<template v-if="liveRow.mode">
              · {{ modeLabel(liveRow) }}</template
            ></NDescriptionsItem
          >
          <NDescriptionsItem
            :label="kindOf(liveRow) === 'directory' ? '目录路径' : '已登记动作'"
          >
            <code class="priv-exact">{{ scopeText(liveRow) }}</code>
          </NDescriptionsItem>
          <NDescriptionsItem
            v-if="kindOf(liveRow) === 'command'"
            label="精确参数"
          >
            <pre class="priv-parameters" data-testid="privilege-parameters">{{
              paramsText(parametersOf(liveRow))
            }}</pre>
          </NDescriptionsItem>
          <NDescriptionsItem label="说明">{{
            display(liveRow.description)
          }}</NDescriptionsItem>
          <template v-if="selected.type === 'request'">
            <NDescriptionsItem label="申请理由">{{
              knownText(liveRow.reason) ? liveRow.reason : "未报告"
            }}</NDescriptionsItem>
            <NDescriptionsItem label="申请时间">{{
              time(liveRow.requestedAt)
            }}</NDescriptionsItem>
            <NDescriptionsItem label="有效期限">{{
              time(liveRow.expiresAt)
            }}</NDescriptionsItem>
            <NDescriptionsItem label="状态">{{
              requestStateLabel(liveRow)[0]
            }}</NDescriptionsItem>
            <NDescriptionsItem
              v-if="
                kindOf(liveRow) === 'command' && stateOf(liveRow) === 'consumed'
              "
              label="主机报告时间"
            >
              <time
                v-if="hostAck(liveRow)"
                :datetime="hostAck(liveRow).at"
                data-testid="privilege-host-outcome-at"
                >{{ time(hostAck(liveRow).at) }}</time
              >
              <span v-else data-testid="privilege-host-outcome-at">未确认</span>
            </NDescriptionsItem>
          </template>
          <template v-else>
            <NDescriptionsItem label="状态">{{
              policyStateLabel(liveRow)
            }}</NDescriptionsItem>
            <NDescriptionsItem
              :label="
                policyStatus(liveRow) === 'enabled'
                  ? '决策'
                  : '原决策（未生效）'
              "
              >{{
                own(policyStates, liveRow.decision)
                  ? policyStates[liveRow.decision][0]
                  : "未知 · 默认拒绝"
              }}</NDescriptionsItem
            >
            <NDescriptionsItem label="最长授权（秒）">{{
              liveRow.maxTtlSeconds ?? liveRow.ttlSeconds ?? "未知"
            }}</NDescriptionsItem>
          </template>
        </NDescriptions>
        <NAlert
          v-if="
            selected.type === 'request' &&
            stateOf(liveRow) === 'pending' &&
            !validScope(liveRow)
          "
          type="warning"
          class="priv-warning"
        >
          Agent 或设备未启用，或资源范围、精确参数不明确。无法批准此申请。
        </NAlert>
      </template>
      <template #footer>
        <NSpace justify="end" wrap size="small">
          <NButton @click="closeDetails">关闭</NButton>
          <template
            v-if="
              !stale &&
              liveRow &&
              selected.type === 'request' &&
              !selected.readOnly
            "
          >
            <NButton
              v-if="stateOf(liveRow) === 'pending'"
              ghost
              type="error"
              :disabled="busy || !rowIdentity(liveRow)"
              data-testid="privilege-reject"
              @click="requestIntent('reject')"
              >拒绝</NButton
            >
            <NButton
              v-if="stateOf(liveRow) === 'pending'"
              type="primary"
              :disabled="busy || !validScope(liveRow)"
              data-testid="privilege-approve"
              @click="requestIntent('approve')"
              >批准</NButton
            >
            <NButton
              v-if="stateOf(liveRow) === 'approved'"
              type="warning"
              :disabled="busy || !rowIdentity(liveRow)"
              data-testid="privilege-revoke"
              @click="requestIntent('revoke')"
              >撤销</NButton
            >
          </template>
          <NButton
            v-else-if="
              !stale &&
              liveRow &&
              selected.type === 'policy' &&
              policyStatus(liveRow) === 'enabled'
            "
            ghost
            type="error"
            :disabled="busy || !knownText(liveRow.id)"
            data-testid="privilege-policy-delete"
            @click="deletePolicy"
            >停用策略</NButton
          >
        </NSpace>
      </template>
    </NModal>

    <NModal
      v-model:show="createOpen"
      preset="card"
      title="新增特权策略"
      :mask-closable="false"
      class="priv-detail-modal"
    >
      <NForm label-placement="top" @submit.prevent="createPolicy">
        <NFormItem label="Agent">
          <NSelect
            v-model:value="agentId"
            :options="agentOptions"
            :disabled="busy"
            filterable
            placeholder="选择一个已登记 Agent"
            data-testid="privilege-policy-agent"
          />
        </NFormItem>
        <NFormItem label="设备">
          <NSelect
            v-model:value="deviceId"
            :options="deviceOptions"
            :disabled="busy"
            filterable
            placeholder="选择一台设备"
            data-testid="privilege-policy-device"
          />
        </NFormItem>
        <NFormItem label="已登记命令资源">
          <NSelect
            v-model:value="resourceId"
            :options="resourceOptions"
            :disabled="busy || !deviceId"
            filterable
            placeholder="选择此设备的固定资源"
            data-testid="privilege-policy-resource"
          />
        </NFormItem>
        <template v-if="resource">
          <NDescriptions
            label-placement="top"
            bordered
            size="small"
            :column="1"
          >
            <NDescriptionsItem label="资源 ID">{{
              resource.id
            }}</NDescriptionsItem>
            <NDescriptionsItem label="固定动作"
              ><code class="priv-exact">{{
                resource.action ?? resource.actionId
              }}</code></NDescriptionsItem
            >
            <NDescriptionsItem label="精确参数">
              <pre class="priv-parameters">{{
                paramsText(resource.parameters)
              }}</pre>
            </NDescriptionsItem>
          </NDescriptions>
          <NAlert
            v-if="!hasFixedParameters || maxTtl === null"
            type="warning"
            class="priv-warning"
          >
            参数或资源允许的授权期限未知。默认拒绝，不允许自动放行。
          </NAlert>
        </template>
        <NFormItem label="决策">
          <NRadioGroup
            v-model:value="decision"
            :disabled="busy"
            data-testid="privilege-policy-decision"
          >
            <NRadioButton value="deny">拒绝</NRadioButton>
            <NRadioButton value="approve" :disabled="!hasFixedParameters"
              >逐次审批</NRadioButton
            >
          </NRadioGroup>
        </NFormItem>
        <NFormItem label="最长授权（秒）">
          <NInputNumber
            v-model:value="maxTtlSeconds"
            :min="1"
            :max="maxTtl ?? undefined"
            :precision="0"
            :disabled="busy || maxTtl === null"
            placeholder="选择资源后设置"
            data-testid="privilege-policy-ttl"
          />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end" wrap>
          <NButton @click="createOpen = false">取消</NButton>
          <NButton
            type="primary"
            :disabled="!canCreate"
            data-testid="privilege-policy-submit"
            @click="createPolicy"
            >继续核对</NButton
          >
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.privilege-view {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.privilege-subtabs {
  margin-bottom: 12px;
}
.privilege-view :deep(.priv-request-state) {
  max-width: 100%;
  min-height: var(--n-height, 22px);
  height: auto;
  padding-block: 2px;
  line-height: 1.4;
  white-space: normal;
}
.privilege-view :deep(.priv-request-state .n-tag__content) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.priv-detail-modal {
  width: min(630px, calc(100vw - 24px));
  max-height: 90dvh;
  overflow: auto;
}
.priv-detail-modal :deep(.n-descriptions-table-content),
.priv-exact {
  overflow-wrap: anywhere;
}
.priv-identity-name,
.priv-identity-id {
  overflow-wrap: anywhere;
}
.priv-identity-id {
  display: block;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  direction: ltr;
  unicode-bidi: isolate;
  color: var(--text-secondary, currentColor);
}
.priv-parameters {
  font: inherit;
  font-family: ui-monospace, monospace;
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.priv-warning {
  margin-block: 12px;
}
</style>
