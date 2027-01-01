<script setup lang="ts">
import { computed, h, onBeforeUnmount, ref, watch } from "vue";
import {
  NAlert,
  NButton,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NModal,
  NSpace,
  NTab,
  NTabs,
  NTag,
  NText,
} from "naive-ui";
import ResourceTableCard from "../../vendor/soybean-resources/ResourceTableCard.vue";
import {
  humanTime,
  hasLiveExpiry,
  remaining,
  type Agent,
  type Device,
  type DirectoryGrant,
  type Intent,
  type Session,
} from "../models";

const props = defineProps<{
  kind: "sessions" | "directories";
  sessions: readonly Session[];
  grants: readonly DirectoryGrant[];
  devices: readonly Device[];
  agents: readonly Agent[];
  busy: boolean;
  focusId?: string | null;
}>();
const emit = defineEmits<{ refresh: []; intent: [value: Intent] }>();
const tab = ref<"pending" | "current" | "history">("pending");
const now = ref(Date.now());
const ticker = window.setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => window.clearInterval(ticker));
const media = window.matchMedia("(max-width:639px)"),
  compact = ref(media.matches);
const resize = () => (compact.value = media.matches);
media.addEventListener("change", resize);
onBeforeUnmount(() => media.removeEventListener("change", resize));
const readOnly = ref(false);
const sessionDetail = ref<Session | null>(null);
const grantDetail = ref<DirectoryGrant | null>(null);
const pager = {
  defaultPageSize: 25,
  pageSizes: [25, 50, 100],
  showSizePicker: true,
};
const activeSession = (r: Session) =>
  r.state === "active" && hasLiveExpiry(r.expiresAt, now.value);
const currentGrant = (r: DirectoryGrant) =>
  r.state === "approved" && hasLiveExpiry(r.expiresAt, now.value);
const pendingSession = (r: Session) =>
  r.state === "pending" && hasLiveExpiry(r.expiresAt, now.value);
const pendingGrant = (r: DirectoryGrant) =>
  r.state === "pending" && hasLiveExpiry(r.expiresAt, now.value);
const trusted = (agentId: string, deviceId: string) =>
  props.agents.some((a) => a.id === agentId && a.trust === "trusted") &&
  props.devices.some((d) => d.id === deviceId && d.trust === "trusted");
const readyGrant = (r: DirectoryGrant) =>
  pendingGrant(r) &&
  !!r.sourcePath &&
  !!r.sandboxPath &&
  trusted(r.agentId, r.deviceId) &&
  props.sessions.some((s) => s.id === r.sessionId && activeSession(s));
const sessionRows = computed(() =>
  props.sessions.filter((r) =>
    tab.value === "pending"
      ? pendingSession(r)
      : tab.value === "current"
        ? activeSession(r)
        : !pendingSession(r) && !activeSession(r),
  ),
);
const grantRows = computed(() =>
  props.grants.filter((r) =>
    tab.value === "pending"
      ? pendingGrant(r)
      : tab.value === "current"
        ? currentGrant(r)
        : !pendingGrant(r) && !currentGrant(r),
  ),
);
const sessionStatus = (
  r: Session,
): [string, "success" | "warning" | "error" | "default" | "info"] => {
  if (r.state === "pending" && hasLiveExpiry(r.expiresAt, now.value))
    return ["待审批", "warning"];
  if (activeSession(r))
    return r.runtimeState === "running"
      ? ["已连接", "success"]
      : ["许可有效", "info"];
  if (r.state === "revoked")
    return r.runtimeState === "stopped" && r.outcomeAt
      ? ["主机报告停止", "default"]
      : ["已撤销·待确认", "warning"];
  if (r.state === "rejected") return ["已拒绝", "error"];
  if (r.state === "expired" || !hasLiveExpiry(r.expiresAt, now.value))
    return r.runtimeState === "stopped" && r.outcomeAt
      ? ["已到期·报告停止", "default"]
      : ["已到期·待确认", "warning"];
  return ["已拒绝", "error"];
};
const grantStatus = (
  r: DirectoryGrant,
): [string, "success" | "warning" | "error" | "default" | "info"] => {
  if (r.state === "pending" && hasLiveExpiry(r.expiresAt, now.value))
    return ["待审批", "warning"];
  if (r.state === "approved" && hasLiveExpiry(r.expiresAt, now.value))
    return r.hostOutcome === "mounted" && r.outcomeAt
      ? ["主机报告挂载", "success"]
      : ["许可有效·待确认", "info"];
  if (r.state === "revoked")
    return r.hostOutcome === "removed" && r.outcomeAt
      ? ["主机报告卸载", "default"]
      : ["已撤销·待确认", "warning"];
  if (r.state === "denied") return ["已拒绝", "error"];
  if (r.state === "failed") return ["执行失败", "error"];
  if (r.state === "consumed") return ["未知状态·不可授权", "error"];
  return r.hostOutcome === "removed" && r.outcomeAt
    ? ["主机报告卸载", "default"]
    : ["已到期·待确认", "warning"];
};
const badge = (
  text: string,
  type: "success" | "warning" | "error" | "default" | "info",
) => h(NTag, { size: "small", bordered: false, type }, { default: () => text });
const label = (name: string, id: string) => h("span", { title: id }, name);
const deviceName = (id: string) =>
  label(props.devices.find((d) => d.id === id)?.name || id, id);
const agentName = (id: string) =>
  label(props.agents.find((d) => d.id === id)?.name || id, id);
const btn = (
  name: string,
  key: string,
  onClick: () => void,
  disabled = false,
  error = false,
) =>
  h(
    NButton,
    {
      size: "small",
      ghost: true,
      type: error ? "error" : "primary",
      disabled: props.busy || disabled,
      "data-testid": key,
      onClick,
    },
    { default: () => name },
  );
const operations = (items: any[]) =>
  h(
    NSpace,
    { wrap: false, size: 6, align: "center" },
    { default: () => items },
  );
const responsive = (columns: any[]) => {
  if (!compact.value) return columns;
  const op = columns.find((c) => c.key === "operate");
  return [
    { ...columns[0], width: 93 },
    { ...columns[1], width: 89 },
    { ...op, width: 67, fixed: undefined },
    ...columns.slice(2, -1),
  ];
};
const openSession = (r: Session, only = false) => {
  readOnly.value = only;
  sessionDetail.value = r;
  grantDetail.value = null;
};
const openGrant = (r: DirectoryGrant, only = false) => {
  readOnly.value = only;
  grantDetail.value = r;
  sessionDetail.value = null;
};
let handledFocus: string | null = null;
watch(
  [() => props.focusId, () => props.sessions, () => props.grants],
  ([key]) => {
    if (!key) {
      handledFocus = null;
      return;
    }
    if (handledFocus === key) return;
    const a =
      props.kind === "sessions"
        ? props.sessions.find((r) => r.id === key)
        : null;
    const b =
      props.kind === "directories"
        ? props.grants.find((r) => r.id === key)
        : null;
    if (a) {
      handledFocus = key;
      tab.value = pendingSession(a)
        ? "pending"
        : activeSession(a)
          ? "current"
          : "history";
      openSession(a, true);
    } else if (b) {
      handledFocus = key;
      tab.value = pendingGrant(b)
        ? "pending"
        : currentGrant(b)
          ? "current"
          : "history";
      openGrant(b, true);
    }
  },
  { immediate: true },
);
function sessionAction(r: Session, decision: "approve" | "reject" | "revoke") {
  if (readOnly.value) return;
  sessionDetail.value = null;
  emit("intent", { kind: "session_decision", id: r.id, decision });
}
function grantAction(
  r: DirectoryGrant,
  decision: "approve" | "reject" | "revoke",
) {
  if (readOnly.value) return;
  grantDetail.value = null;
  emit("intent", { kind: "directory_decision", id: r.id, decision });
}
const sessionColumns = computed(() =>
  responsive([
    {
      key: "agent",
      title: "Agent",
      width: 124,
      alwaysVisible: true,
      ellipsis: { tooltip: true },
      render: (r: Session) => agentName(r.agentId),
    },
    {
      key: "state",
      title: "状态",
      width: 140,
      alwaysVisible: true,
      render: (r: Session) => badge(...sessionStatus(r)),
    },
    {
      key: "device",
      title: "目标设备",
      width: 148,
      ellipsis: { tooltip: true },
      render: (r: Session) => deviceName(r.deviceId),
    },
    {
      key: "workspace",
      title: "工作区",
      width: 184,
      ellipsis: { tooltip: true },
    },
    {
      key: "runtimeState",
      title: "执行端回执",
      width: 133,
      render: (r: Session) =>
        ({
          unknown: "未确认",
          running: "已运行",
          stop_pending: "待结束",
          stopped: "主机报告停止",
        })[r.runtimeState],
    },
    {
      key: "createdAt",
      title: "开始申请",
      width: 174,
      render: (r: Session) => humanTime(r.createdAt),
    },
    {
      key: "expiresAt",
      title: "剩余有效期",
      width: 135,
      render: (r: Session) => remaining(r.expiresAt, now.value),
    },
    {
      key: "operate",
      title: "操作",
      width: tab.value === "pending" ? 160 : tab.value === "current" ? 142 : 70,
      alwaysVisible: true,
      fixed: "right",
      render: (r: Session) =>
        operations([
          btn("详情", "session-detail-" + r.id, () => openSession(r)),
          ...(compact.value
            ? []
            : pendingSession(r)
              ? [
                  btn(
                    "批准",
                    "session-approve-" + r.id,
                    () =>
                      emit("intent", {
                        kind: "session_decision",
                        id: r.id,
                        decision: "approve",
                      }),
                    !trusted(r.agentId, r.deviceId),
                  ),
                  btn(
                    "拒绝",
                    "session-reject-" + r.id,
                    () =>
                      emit("intent", {
                        kind: "session_decision",
                        id: r.id,
                        decision: "reject",
                      }),
                    false,
                    true,
                  ),
                ]
              : activeSession(r)
                ? [
                    btn(
                      "强制结束",
                      "session-revoke-" + r.id,
                      () =>
                        emit("intent", {
                          kind: "session_decision",
                          id: r.id,
                          decision: "revoke",
                        }),
                      false,
                      true,
                    ),
                  ]
                : []),
        ]),
    },
  ]),
);
const grantColumns = computed(() =>
  responsive([
    {
      key: "agent",
      title: "Agent",
      width: 124,
      alwaysVisible: true,
      ellipsis: { tooltip: true },
      render: (r: DirectoryGrant) => agentName(r.agentId),
    },
    {
      key: "state",
      title: "状态",
      width: 140,
      alwaysVisible: true,
      render: (r: DirectoryGrant) => badge(...grantStatus(r)),
    },
    {
      key: "device",
      title: "目标设备",
      width: 142,
      ellipsis: { tooltip: true },
      render: (r: DirectoryGrant) => deviceName(r.deviceId),
    },
    {
      key: "source",
      title: "宿主目录",
      width: 196,
      ellipsis: { tooltip: true },
      render: (r: DirectoryGrant) => r.sourcePath || "未报告",
    },
    {
      key: "destination",
      title: "隔离区路径",
      width: 180,
      ellipsis: { tooltip: true },
      render: (r: DirectoryGrant) => r.sandboxPath || "未报告",
    },
    {
      key: "mode",
      title: "访问模式",
      width: 108,
      render: (r: DirectoryGrant) =>
        badge(
          r.mode === "ro" ? "只读 RO" : "读写 RW",
          r.mode === "ro" ? "info" : "warning",
        ),
    },
    {
      key: "expiresAt",
      title: "有效期",
      width: 135,
      render: (r: DirectoryGrant) => remaining(r.expiresAt, now.value),
    },
    {
      key: "operate",
      title: "操作",
      width: tab.value === "pending" ? 160 : tab.value === "current" ? 130 : 70,
      alwaysVisible: true,
      fixed: "right",
      render: (r: DirectoryGrant) =>
        operations([
          btn("详情", "directory-detail-" + r.id, () => openGrant(r)),
          ...(compact.value
            ? []
            : pendingGrant(r)
              ? [
                  btn(
                    "批准",
                    "directory-approve-" + r.id,
                    () =>
                      emit("intent", {
                        kind: "directory_decision",
                        id: r.id,
                        decision: "approve",
                      }),
                    !readyGrant(r),
                  ),
                  btn(
                    "拒绝",
                    "directory-reject-" + r.id,
                    () =>
                      emit("intent", {
                        kind: "directory_decision",
                        id: r.id,
                        decision: "reject",
                      }),
                    false,
                    true,
                  ),
                ]
              : currentGrant(r)
                ? [
                    btn(
                      "撤销",
                      "directory-revoke-" + r.id,
                      () =>
                        emit("intent", {
                          kind: "directory_decision",
                          id: r.id,
                          decision: "revoke",
                        }),
                      false,
                      true,
                    ),
                  ]
                : []),
        ]),
    },
  ]),
);
</script>
<template>
  <div class="resource-stack flex-col-stretch gap-16px">
    <NAlert :type="kind === 'sessions' ? 'info' : 'warning'" :show-icon="true">
      <template v-if="kind === 'sessions'"
        >登录许可只授权该隔离工作区。撤销将请求终止整组进程；只有执行端回执确认后才显示已结束。</template
      >
      <template v-else
        >目录许可必须对应已信任的身份、设备和明确隔离区路径。RO 只读；RW
        允许修改指定目录。撤销后需等待执行端确认，已读写数据不会自动恢复。</template
      >
    </NAlert>
    <NTabs
      v-model:value="tab"
      type="segment"
      :animated="false"
      aria-label="按授权状态筛选"
    >
      <NTab name="pending" data-testid="access-tab-pending">待审批</NTab
      ><NTab name="current" data-testid="access-tab-current">有效许可</NTab
      ><NTab name="history" data-testid="access-tab-history">历史</NTab>
    </NTabs>
    <ResourceTableCard
      :key="kind + '-' + tab"
      :title="kind === 'sessions' ? '会话列表' : '目录授权列表'"
      :columns="kind === 'sessions' ? sessionColumns : grantColumns"
      :data="kind === 'sessions' ? sessionRows : grantRows"
      :loading="busy"
      :pagination="pager"
      :row-props="(r: any) => ({ 'data-testid': kind + '-row-' + r.id })"
      @refresh="emit('refresh')"
    >
      <template #empty
        ><NEmpty
          :description="
            tab === 'pending'
              ? '暂无待审批申请'
              : tab === 'current'
                ? '暂无有效许可'
                : '暂无历史记录'
          "
      /></template>
    </ResourceTableCard>
    <NModal
      :show="!!sessionDetail"
      preset="card"
      title="会话详情"
      class="aag2-detail"
      :style="{ width: 'min(520px, calc(100vw - 28px))' }"
      @update:show="
        (v) => {
          if (!v) sessionDetail = null;
        }
      "
    >
      <NDescriptions
        v-if="sessionDetail"
        :column="1"
        label-placement="left"
        bordered
      >
        <NDescriptionsItem label="状态">{{
          sessionStatus(sessionDetail)[0]
        }}</NDescriptionsItem>
        <NDescriptionsItem label="Agent">{{
          agents.find((a) => a.id === sessionDetail?.agentId)?.name ||
          sessionDetail.agentId
        }}</NDescriptionsItem>
        <NDescriptionsItem label="设备">{{
          devices.find((d) => d.id === sessionDetail?.deviceId)?.name ||
          sessionDetail.deviceId
        }}</NDescriptionsItem>
        <NDescriptionsItem label="工作区">{{
          sessionDetail.workspace
        }}</NDescriptionsItem>
        <NDescriptionsItem label="客户端指纹"
          ><code class="aag2-code">{{
            sessionDetail.fingerprint
          }}</code></NDescriptionsItem
        >
        <NDescriptionsItem label="会话 ID"
          ><code class="aag2-code">{{
            sessionDetail.id
          }}</code></NDescriptionsItem
        >
        <NDescriptionsItem label="截止时间">{{
          humanTime(sessionDetail.expiresAt)
        }}</NDescriptionsItem>
        <NDescriptionsItem label="主机回执时间">{{
          humanTime(sessionDetail.outcomeAt)
        }}</NDescriptionsItem>
      </NDescriptions>
      <NSpace
        v-if="sessionDetail && !readOnly"
        justify="end"
        class="aag2-detail-actions"
      >
        <NButton
          v-if="pendingSession(sessionDetail)"
          type="primary"
          :disabled="
            busy || !trusted(sessionDetail.agentId, sessionDetail.deviceId)
          "
          @click="sessionAction(sessionDetail, 'approve')"
          >批准</NButton
        >
        <NButton
          v-if="pendingSession(sessionDetail)"
          type="error"
          :disabled="busy"
          @click="sessionAction(sessionDetail, 'reject')"
          >拒绝</NButton
        >
        <NButton
          v-if="activeSession(sessionDetail)"
          type="error"
          :disabled="busy"
          @click="sessionAction(sessionDetail, 'revoke')"
          >强制结束</NButton
        >
      </NSpace>
    </NModal>
    <NModal
      :show="!!grantDetail"
      preset="card"
      title="目录许可详情"
      class="aag2-detail"
      :style="{ width: 'min(520px, calc(100vw - 28px))' }"
      @update:show="
        (v) => {
          if (!v) grantDetail = null;
        }
      "
    >
      <NDescriptions
        v-if="grantDetail"
        :column="1"
        label-placement="left"
        bordered
      >
        <NDescriptionsItem label="Agent">{{
          agents.find((a) => a.id === grantDetail?.agentId)?.name ||
          grantDetail.agentId
        }}</NDescriptionsItem>
        <NDescriptionsItem label="设备">{{
          devices.find((d) => d.id === grantDetail?.deviceId)?.name ||
          grantDetail.deviceId
        }}</NDescriptionsItem>
        <NDescriptionsItem label="宿主目录"
          ><code class="aag2-code">{{
            grantDetail.sourcePath || "未报告，不能批准"
          }}</code></NDescriptionsItem
        >
        <NDescriptionsItem label="隔离区路径"
          ><code class="aag2-code">{{
            grantDetail.sandboxPath || "未报告，不能批准"
          }}</code></NDescriptionsItem
        >
        <NDescriptionsItem label="模式">{{
          grantDetail.mode === "ro" ? "只读 RO" : "读写 RW"
        }}</NDescriptionsItem>
        <NDescriptionsItem label="原因">{{
          grantDetail.reason || "未报告"
        }}</NDescriptionsItem>
        <NDescriptionsItem label="截止时间">{{
          humanTime(grantDetail.expiresAt)
        }}</NDescriptionsItem>
        <NDescriptionsItem label="主机报告"
          >{{
            grantDetail.outcomeAt && grantDetail.hostOutcome === "mounted"
              ? "已挂载"
              : grantDetail.outcomeAt && grantDetail.hostOutcome === "removed"
                ? "已卸载"
                : "未确认"
          }}
          · {{ humanTime(grantDetail.outcomeAt) }}</NDescriptionsItem
        >
        <NDescriptionsItem label="会话 ID"
          ><code class="aag2-code">{{
            grantDetail.sessionId
          }}</code></NDescriptionsItem
        >
      </NDescriptions>
      <NSpace
        v-if="grantDetail && !readOnly"
        justify="end"
        class="aag2-detail-actions"
      >
        <NButton
          v-if="pendingGrant(grantDetail)"
          type="primary"
          :disabled="busy || !readyGrant(grantDetail)"
          @click="grantAction(grantDetail, 'approve')"
          >批准</NButton
        >
        <NButton
          v-if="pendingGrant(grantDetail)"
          type="error"
          :disabled="busy"
          @click="grantAction(grantDetail, 'reject')"
          >拒绝</NButton
        >
        <NButton
          v-if="currentGrant(grantDetail)"
          type="error"
          :disabled="busy"
          @click="grantAction(grantDetail, 'revoke')"
          >撤销</NButton
        >
      </NSpace>
    </NModal>
  </div>
</template>
<style scoped>
.aag2-detail-actions {
  margin-top: 16px;
}
.aag2-code {
  overflow-wrap: anywhere;
  user-select: all;
}
.aag2-detail {
  max-height: calc(100dvh - 32px);
  overflow: auto;
}
</style>
