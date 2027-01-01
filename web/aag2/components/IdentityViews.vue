<script setup>
// AAG2 identity views use the official Soybean Admin resource table adapter.
// This view never enrolls, trusts or revokes a device on its own. All changes
// remain confirmation intents; the owner-facing parent and Hub enforce them.
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  NAlert,
  NButton,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NFlex,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NTab,
  NTabs,
  NTag,
} from "naive-ui";
import ResourceTableCard from "../../vendor/soybean-resources/ResourceTableCard.vue";

const props = defineProps({
  kind: {
    type: String,
    required: true,
    validator: (v) => ["devices", "agents"].includes(v),
  },
  devices: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
  focusId: { type: String, default: null },
});
const emit = defineEmits(["refresh", "intent"]);
const isDevice = computed(() => props.kind === "devices");
const subject = computed(() => (isDevice.value ? "device" : "agent"));
const title = computed(() => (isDevice.value ? "设备列表" : "Agent 列表"));
const records = computed(() => (isDevice.value ? props.devices : props.agents));
const tab = ref(isDevice.value ? "pending" : "trusted");
const container = ref(null);
const tableWidth = ref(0);
const clock = ref(Date.now());
let resizeTable, expiryTimer;
function measureTable() {
  const el = container.value?.querySelector(".n-data-table");
  if (el) tableWidth.value = Math.floor(el.clientWidth);
}
onMounted(() => {
  measureTable();
  expiryTimer = window.setInterval(() => {
    clock.value = Date.now();
  }, 1000);
  const el = container.value?.querySelector(".n-data-table");
  if (el && typeof ResizeObserver !== "undefined") {
    resizeTable = new ResizeObserver(measureTable);
    resizeTable.observe(el);
  }
});
onBeforeUnmount(() => {
  resizeTable?.disconnect();
  window.clearInterval(expiryTimer);
});
const compact = computed(() => tableWidth.value > 0 && tableWidth.value < 640);

const detailOpen = ref(false);
const readOnlyDetail = ref(false);
const detailId = ref(null);
const addOpen = ref(false);
const agentName = ref("");
const publicKey = ref("");
const addError = ref("");
const details = computed(() => currentRecord(detailId.value));

function clearAddDraft() {
  agentName.value = "";
  publicKey.value = "";
  addError.value = "";
}
watch(addOpen, (open) => {
  if (!open) clearAddDraft();
});
watch(detailOpen, (open) => {
  if (!open) detailId.value = null;
});
watch(
  () => props.kind,
  () => {
    tab.value = isDevice.value ? "pending" : "trusted";
    detailOpen.value = false;
    detailId.value = null;
    addOpen.value = false;
    clearAddDraft();
  },
);
function currentRecord(id) {
  // If an ID disappears or is duplicated during refresh, don't guess which
  // identity the owner meant. The Hub rechecks the transition at execution.
  const found = records.value.filter((r) => r?.id === id);
  return found.length === 1 ? found[0] : null;
}
const tabs = computed(() =>
  isDevice.value
    ? [
        { id: "pending", label: "待审批", states: ["pending"] },
        { id: "trusted", label: "已信任", states: ["trusted"] },
        { id: "history", label: "历史", states: ["rejected", "revoked"] },
      ]
    : [
        { id: "trusted", label: "已启用", states: ["trusted"] },
        { id: "revoked", label: "已撤销", states: ["revoked"] },
      ],
);
// Authenticated device notifications open only a read-only record. Wait for
// the requested ID to actually be present; never guess based on name or state.
let openedFocus = null,
  requestedFocus = null;
watch(
  [() => props.focusId, records, () => props.kind],
  () => {
    const id = props.focusId;
    if (!isDevice.value || !id) {
      openedFocus = requestedFocus = null;
      return;
    }
    if (requestedFocus !== id) {
      requestedFocus = id;
      openedFocus = null;
      // If a second, not-yet-loaded notification arrives, do not display a
      // previous identity's details as though they belonged to the new ID.
      if (detailId.value !== id) {
        detailOpen.value = false;
        detailId.value = null;
      }
    }
    if (openedFocus === id) return;
    const record = currentRecord(id);
    const target = tabs.value.find((item) =>
      item.states.includes(record?.trust),
    );
    if (!record || !target) return;
    tab.value = target.id;
    detailId.value = id;
    readOnlyDetail.value = true;
    detailOpen.value = true;
    openedFocus = id;
  },
  { immediate: true, flush: "post" },
);
function tabCount(states) {
  return records.value.filter((r) => states.includes(r?.trust)).length;
}
function selectTab(id) {
  if (tabs.value.some((t) => t.id === id)) {
    tab.value = id;
    detailOpen.value = false;
  }
}
async function onTabKey(event, id) {
  const index = tabs.value.findIndex((item) => item.id === id);
  const count = tabs.value.length;
  if (index < 0 || !count) return;
  const next = {
    ArrowLeft: (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const newId = tabs.value[next].id;
  selectTab(newId);
  await nextTick();
  container.value?.querySelector("#identity-tab-" + newId)?.focus();
}
const rows = computed(() => {
  const states = tabs.value.find((t) => t.id === tab.value)?.states ?? [];
  return records.value.filter(
    (r) =>
      r &&
      typeof r.id === "string" &&
      r.id.length > 0 &&
      states.includes(r.trust),
  );
});
function stateLabel(state) {
  return (
    {
      pending: "待审批",
      trusted: isDevice.value ? "已信任" : "已启用",
      rejected: "已拒绝",
      revoked: "已撤销",
    }[state] ?? "未知"
  );
}
function displayState(row) {
  return row.trust === "pending" && hasExpired(row)
    ? "已过期"
    : stateLabel(row.trust);
}
function displayStateType(row) {
  return row.trust === "pending" && hasExpired(row)
    ? "default"
    : stateType(row.trust);
}
function stateType(state) {
  return (
    {
      pending: "warning",
      trusted: "success",
      rejected: "error",
      revoked: "default",
    }[state] ?? "default"
  );
}
function formatTime(value) {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { hour12: false })
    : "—";
}
function displayValue(value) {
  return typeof value === "string" && value.trim() ? value : "—";
}
function validFingerprint(record) {
  return (
    typeof record?.fingerprint === "string" &&
    record.fingerprint.trim().length > 0
  );
}
function hasExpired(record) {
  const until = Date.parse(record?.expiresAt ?? "");
  return !Number.isFinite(until) || until <= Math.max(clock.value, Date.now());
}
function canAct(row, decision) {
  if (props.busy || !row) return false;
  if (decision === "approve")
    return (
      isDevice.value &&
      row.trust === "pending" &&
      validFingerprint(row) &&
      !hasExpired(row)
    );
  if (decision === "reject") return isDevice.value && row.trust === "pending";
  if (decision === "revoke") return row.trust === "trusted";
  return false;
}
function propose(row, decision) {
  const live = currentRecord(row?.id);
  if (
    !live ||
    live.trust !== row.trust ||
    live.fingerprint !== row.fingerprint ||
    !canAct(live, decision)
  )
    return;
  // The parent confirms the full fingerprint for approval and confirms every
  // mutation. No permission is granted by a selection or by opening details.
  emit("intent", {
    kind: "trust",
    subject: subject.value,
    id: live.id,
    decision,
  });
  detailOpen.value = false;
}
function openDetails(row) {
  if (!currentRecord(row.id)) return;
  detailId.value = row.id;
  readOnlyDetail.value = false;
  detailOpen.value = true;
}
function showAdd() {
  if (isDevice.value || props.busy) return;
  clearAddDraft();
  addOpen.value = true;
}
function parseEd25519(value) {
  // Accept one OpenSSH public line, optionally followed by its human comment;
  // never accept a private key, token or PEM. Ed25519's OpenSSH public wire
  // format is exactly: 11-byte algorithm string followed by 32-byte public key.
  const match =
    /^ssh-ed25519[ \t]+([A-Za-z0-9+/]{68})(?:[ \t]+[^\r\n]*)?$/.exec(
      value.trim(),
    );
  if (!match) return null;
  try {
    const wire = atob(match[1]);
    if (
      wire.length !== 51 ||
      btoa(wire) !== match[1] ||
      !wire.startsWith("\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20")
    )
      return null;
    return "ssh-ed25519 " + match[1];
  } catch {
    return null;
  }
}
function submitAgent() {
  if (props.busy || isDevice.value || !addOpen.value) return;
  const name = agentName.value.trim();
  if (!name || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) {
    addError.value = "请输入不超过 64 个字符的 Agent 名称。";
    return;
  }
  const key = parseEd25519(publicKey.value);
  if (!key) {
    addError.value =
      "请粘贴一行以 ssh-ed25519 开头的 OpenSSH 公钥。不要填写私钥。";
    return;
  }
  addOpen.value = false;
  clearAddDraft();
  emit("intent", { kind: "agent_add", name, publicKey: key });
}
function makeTag(row) {
  return h(
    NTag,
    { type: displayStateType(row), size: "small", bordered: false },
    () => displayState(row),
  );
}
function action(row, label, decision, type) {
  return h(
    NButton,
    {
      size: "small",
      ghost: !compact.value,
      quaternary: compact.value,
      class: "identity-table-action",
      type,
      disabled: !canAct(row, decision),
      title:
        decision === "approve" && hasExpired(row)
          ? "登记申请已过期或未报告有效期"
          : undefined,
      "data-testid": "identity-" + decision,
      "aria-label": label + " " + displayValue(row.name),
      onClick: () => propose(row, decision),
    },
    () => label,
  );
}
const nameColumn = {
  key: "name",
  title: computed(() => (isDevice.value ? "设备名称" : "Agent 名称")),
  width: 180,
  alwaysVisible: true,
  className: "identity-name-cell",
  render: (row) =>
    h(
      NButton,
      {
        text: true,
        type: "primary",
        class: "identity-detail-link",
        "data-testid": "identity-detail",
        "aria-label": "查看 " + displayValue(row.name) + " 的完整身份详情",
        onClick: () => openDetails(row),
      },
      () => displayValue(row.name),
    ),
};
const statusColumn = {
  key: "status",
  title: "状态",
  width: 96,
  alwaysVisible: true,
  className: "identity-status-cell",
  render: makeTag,
};
const fingerprintColumn = {
  key: "fingerprint",
  title: "身份指纹",
  width: 285,
  render: (row) =>
    h(
      "code",
      { class: "identity-fingerprint", "data-testid": "identity-fingerprint" },
      displayValue(row.fingerprint),
    ),
};
const creationColumn = {
  key: "registeredAt",
  title: "登记时间",
  width: 166,
  render: (row) => formatTime(row.registeredAt),
};
const expiryColumn = {
  key: "expiresAt",
  title: "申请有效期",
  width: 166,
  render: (row) => formatTime(row.expiresAt),
};
const actionsColumn = {
  key: "actions",
  title: "操作",
  width: 128,
  fixed: "right",
  alwaysVisible: true,
  className: "identity-actions-cell",
  render: (row) =>
    h(NFlex, { size: 4, wrap: false }, () => {
      if (isDevice.value && row.trust === "pending")
        return [
          action(row, "信任", "approve", "primary"),
          action(row, "拒绝", "reject", "error"),
        ];
      if (row.trust === "trusted")
        return [action(row, "撤销", "revoke", "error")];
      return [
        h(
          NButton,
          {
            size: "small",
            quaternary: compact.value,
            ghost: !compact.value,
            class: "identity-table-action",
            onClick: () => openDetails(row),
          },
          () => "详情",
        ),
      ];
    }),
};
const columns = computed(() => {
  const name = { ...nameColumn, title: nameColumn.title.value };
  const more = [fingerprintColumn, creationColumn];
  if (isDevice.value && tab.value === "pending") more.push(expiryColumn);
  const twoActions = isDevice.value && tab.value === "pending";
  if (!compact.value)
    return [
      name,
      statusColumn,
      ...more,
      { ...actionsColumn, width: twoActions ? 128 : 96 },
    ];
  // The decision fields fit in the visible mobile table, while the canonical
  // fingerprint and dates remain real horizontally scrollable columns.
  const state = { ...statusColumn, width: 66 };
  const operation = {
    ...actionsColumn,
    width: twoActions ? 108 : 64,
    fixed: undefined,
  };
  name.width = Math.max(
    64,
    tableWidth.value - state.width - operation.width - 2,
  );
  return [name, state, operation, ...more];
});
const scrollX = computed(() =>
  columns.value.reduce((sum, c) => sum + c.width, 0),
);
const emptyLabel = computed(() => {
  if (isDevice.value && tab.value === "pending") return "暂无设备信任申请";
  if (isDevice.value && tab.value === "trusted") return "暂无已信任设备";
  if (isDevice.value) return "暂无设备信任历史";
  return tab.value === "trusted" ? "暂无已启用 Agent" : "暂无已撤销 Agent";
});
const pagination = computed(() =>
  rows.value.length > 20
    ? {
        pageSize: 20,
        showSizePicker: false,
        showQuickJumper: false,
      }
    : false,
);
function detailAction(decision) {
  if (!readOnlyDetail.value && details.value) propose(details.value, decision);
}
</script>

<template>
  <div
    ref="container"
    class="identity-resource-page"
    :class="{ 'identity-compact': compact }"
  >
    <ResourceTableCard
      :title="title"
      :columns="columns"
      :data="rows"
      :row-key="(row) => row.id"
      :row-props="(row) => ({ 'data-testid': subject + '-' + row.id })"
      :scroll-x="scrollX"
      :loading="busy"
      :pagination="pagination"
      :table-attrs="{
        id: 'identity-panel-' + tab,
        role: 'tabpanel',
        'aria-labelledby': 'identity-tab-' + tab,
      }"
      :data-testid="'identity-' + kind"
      @refresh="!busy && emit('refresh')"
    >
      <template #toolbar>
        <NButton
          v-if="!isDevice"
          size="small"
          type="primary"
          ghost
          :disabled="busy"
          data-testid="identity-agent-add"
          @click="showAdd"
        >
          添加 Agent
        </NButton>
      </template>
      <template #before-table>
        <NTabs
          size="small"
          type="line"
          :value="tab"
          data-testid="identity-tabs"
          role="tablist"
          :aria-label="isDevice ? '设备信任状态' : 'Agent 状态'"
          @update:value="selectTab"
        >
          <NTab
            v-for="item in tabs"
            :key="item.id"
            :name="item.id"
            :id="'identity-tab-' + item.id"
            :data-testid="'identity-tab-' + item.id"
            role="tab"
            :tabindex="tab === item.id ? 0 : -1"
            :aria-selected="tab === item.id"
            :aria-controls="'identity-panel-' + item.id"
            @keydown="onTabKey($event, item.id)"
            @keydown.enter.prevent="selectTab(item.id)"
            @keydown.space.prevent="selectTab(item.id)"
          >
            {{ item.label }} · {{ tabCount(item.states) }}
          </NTab>
        </NTabs>
        <p class="identity-hint" v-if="isDevice">
          点击名称查看完整指纹。信任仅确认设备身份，不授予访问权限。
        </p>
      </template>
      <template #empty>
        <NEmpty :description="emptyLabel">
          <template v-if="isDevice && tab === 'pending'" #extra
            >设备通过 CLI 登记后会显示在这里。</template
          >
        </NEmpty>
      </template>
    </ResourceTableCard>

    <NModal
      v-model:show="detailOpen"
      preset="card"
      class="identity-modal"
      :bordered="false"
      title="身份详情"
    >
      <NDescriptions v-if="details" bordered :column="1" label-placement="top">
        <NDescriptionsItem label="名称">{{
          displayValue(details.name)
        }}</NDescriptionsItem>
        <NDescriptionsItem label="身份 ID">
          <code class="identity-fingerprint">{{
            displayValue(details.id)
          }}</code>
        </NDescriptionsItem>
        <NDescriptionsItem label="状态">
          <NTag
            :type="displayStateType(details)"
            size="small"
            :bordered="false"
            >{{ displayState(details) }}</NTag
          >
        </NDescriptionsItem>
        <NDescriptionsItem label="完整指纹">
          <code
            class="identity-fingerprint"
            data-testid="identity-full-fingerprint"
            >{{ displayValue(details.fingerprint) }}</code
          >
        </NDescriptionsItem>
        <NDescriptionsItem label="登记时间">{{
          formatTime(details.registeredAt)
        }}</NDescriptionsItem>
        <NDescriptionsItem
          v-if="isDevice && details.trust === 'pending'"
          label="申请有效期"
          >{{ formatTime(details.expiresAt) }}</NDescriptionsItem
        >
      </NDescriptions>
      <NEmpty v-else description="此身份已不在列表中，请重新刷新。" />
      <NAlert
        v-if="isDevice && details?.trust === 'pending'"
        type="info"
        class="identity-info"
      >
        请逐字核对目标设备终端显示的完整指纹。只有你确认这次登记由自己发起，才信任这个设备。
      </NAlert>
      <template #footer>
        <NFlex justify="end">
          <NButton @click="detailOpen = false">关闭</NButton>
          <template
            v-if="
              !readOnlyDetail &&
              details &&
              isDevice &&
              details.trust === 'pending'
            "
          >
            <NButton
              type="error"
              secondary
              :disabled="!canAct(details, 'reject')"
              @click="detailAction('reject')"
            >
              拒绝
            </NButton>
            <NButton
              type="primary"
              :disabled="!canAct(details, 'approve')"
              data-testid="identity-detail-approve"
              @click="detailAction('approve')"
            >
              信任
            </NButton>
          </template>
          <NButton
            v-else-if="!readOnlyDetail && details?.trust === 'trusted'"
            type="error"
            secondary
            :disabled="!canAct(details, 'revoke')"
            @click="detailAction('revoke')"
            >撤销</NButton
          >
        </NFlex>
      </template>
    </NModal>

    <NModal
      v-model:show="addOpen"
      preset="card"
      class="identity-modal"
      :bordered="false"
      title="添加 Agent"
      :mask-closable="false"
    >
      <NForm :show-require-mark="false" @submit.prevent="submitAgent">
        <NFormItem label="Agent 名称">
          <NInput
            v-model:value="agentName"
            maxlength="64"
            placeholder="例如：Dot"
            data-testid="identity-agent-name"
            :input-props="{ 'aria-label': 'Agent 名称' }"
            :disabled="busy"
          />
        </NFormItem>
        <NFormItem label="OpenSSH Ed25519 公钥">
          <NInput
            v-model:value="publicKey"
            type="textarea"
            maxlength="512"
            placeholder="ssh-ed25519 AAAAC3…"
            :autosize="{ minRows: 3 }"
            data-testid="identity-agent-public-key"
            :input-props="{
              'aria-label': 'OpenSSH Ed25519 公钥',
              autocomplete: 'off',
              spellcheck: false,
            }"
            :disabled="busy"
          />
        </NFormItem>
        <NAlert
          v-if="addError"
          type="error"
          role="alert"
          data-testid="identity-agent-add-error"
          >{{ addError }}</NAlert
        >
        <NFlex justify="end" class="identity-info">
          <NButton @click="addOpen = false">取消</NButton>
          <NButton
            type="primary"
            attr-type="submit"
            :disabled="busy"
            data-testid="identity-agent-add-submit"
            >继续确认</NButton
          >
        </NFlex>
      </NForm>
    </NModal>
  </div>
</template>
<style scoped>
.identity-resource-page {
  min-width: 0;
}
.identity-hint {
  font-size: 13px;
  margin: 8px 0 12px;
  color: var(--aag-theme-text-3, inherit);
}
:deep(.identity-detail-link) {
  width: 100%;
  justify-content: flex-start;
  white-space: normal;
  text-align: left;
}
:deep(.identity-detail-link .n-button__content) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.identity-compact :deep(.identity-name-cell),
.identity-compact :deep(.identity-status-cell),
.identity-compact :deep(.identity-actions-cell) {
  padding-inline: 6px;
}
.identity-compact :deep(.identity-table-action) {
  min-width: 43px;
  min-height: 40px;
  padding-inline: 2px;
}
.identity-info {
  margin-top: 12px;
}
</style>
<style>
.identity-modal {
  width: min(560px, calc(100% - 24px));
}
.identity-fingerprint {
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  font-size: 12px;
}
</style>
