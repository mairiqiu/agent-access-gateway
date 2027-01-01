<script setup lang="ts">
import { computed, h, ref, watch, onBeforeUnmount } from "vue";
import {
  NAlert,
  NButton,
  NCard,
  NEmpty,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  NTab,
  NTabs,
  NTag,
  NText,
} from "naive-ui";
import ResourceTableCard from "../../vendor/soybean-resources/ResourceTableCard.vue";
import type { AccessPolicy, Agent, Device, Intent, Resource } from "../models";
const props = defineProps<{
  resources: readonly Resource[];
  policies: readonly AccessPolicy[];
  devices: readonly Device[];
  agents: readonly Agent[];
  busy: boolean;
}>();
const emit = defineEmits<{ refresh: []; intent: [Intent] }>();
const tab = ref<"resources" | "session" | "directory">("resources"),
  open = ref(false),
  err = ref("");
const type = ref<"directory" | "command">("directory"),
  device = ref<string | null>(null),
  agent = ref<string | null>(null),
  resource = ref<string | null>(null),
  name = ref(""),
  source = ref(""),
  mode = ref<"ro" | "rw" | "shell" | "once">("ro"),
  ttl = ref<number | null>(300),
  decision = ref<"deny" | "approve" | "allow">("approve");
const deviceOptions = computed(() =>
  props.devices
    .filter((d) => d.trust === "trusted")
    .map((d) => ({ label: d.name, value: d.id })),
);
const agentOptions = computed(() =>
  props.agents
    .filter((a) => a.trust === "trusted")
    .map((a) => ({ label: a.name, value: a.id })),
);
const resourceOptions = computed(() =>
  props.resources
    .filter(
      (r) =>
        r.deviceId === device.value &&
        r.kind === "directory" &&
        r.status !== "disabled" &&
        r.sourcePath &&
        r.sandboxPath,
    )
    .map((r) => ({ label: r.name + " · " + r.sourcePath, value: r.id })),
);
const choice = computed(() =>
  props.resources.find((r) => r.id === resource.value),
);
const maxTTL = computed(() =>
  tab.value === "resources"
    ? type.value === "command"
      ? 300
      : 86400
    : tab.value === "session"
      ? 86400
      : choice.value?.maxTtlSeconds || 0,
);
const modeOptions = computed(() =>
  tab.value === "session"
    ? [{ label: "隔离工作区会话", value: "shell" }]
    : type.value === "command" && tab.value === "resources"
      ? [{ label: "固定单次特权操作", value: "once" }]
      : [
          { label: "只读 RO", value: "ro" },
          ...(tab.value === "resources" || choice.value?.maxMode === "rw"
            ? [{ label: "读写 RW", value: "rw" }]
            : []),
        ],
);
const media = window.matchMedia("(max-width:639px)"),
  compact = ref(media.matches);
const resize = () => (compact.value = media.matches);
media.addEventListener("change", resize);
onBeforeUnmount(() => media.removeEventListener("change", resize));
const fit = (cols: any[]) =>
  compact.value
    ? [
        { ...cols[0], width: 94 },
        { ...cols[1], width: 82 },
        { ...cols.at(-1), width: 72, fixed: undefined },
        ...cols.slice(2, -1),
      ]
    : cols;
const rows = computed(() => props.policies.filter((p) => p.kind === tab.value));
function reset() {
  type.value = "directory";
  device.value = null;
  agent.value = null;
  resource.value = null;
  name.value = "";
  source.value = "";
  mode.value = tab.value === "session" ? "shell" : "ro";
  ttl.value = 300;
  decision.value = "approve";
  err.value = "";
  open.value = true;
}
watch(device, () => {
  resource.value = null;
  mode.value =
    tab.value === "session"
      ? "shell"
      : type.value === "command" && tab.value === "resources"
        ? "once"
        : "ro";
});
watch(resource, () => {
  mode.value = "ro";
  if (maxTTL.value && ttl.value && ttl.value > maxTTL.value)
    ttl.value = maxTTL.value;
});
watch(type, () => {
  mode.value = type.value === "command" ? "once" : "ro";
  if (type.value === "command") ttl.value = 300;
});
function submit() {
  if (
    !device.value ||
    !deviceOptions.value.some((d) => d.value === device.value) ||
    !ttl.value ||
    !Number.isSafeInteger(ttl.value) ||
    ttl.value < 1 ||
    ttl.value > maxTTL.value
  ) {
    err.value = "请选择已信任设备并填写范围内的有效期。";
    return;
  }
  if (tab.value === "resources") {
    if (
      !name.value ||
      name.value.length > 64 ||
      name.value !== name.value.trim() ||
      /[\x00-\x1f\x7f]/.test(name.value)
    ) {
      err.value = "资源名称须为 1–64 个字符，不含首尾空格。";
      return;
    }
    if (type.value === "directory") {
      const p = source.value.trim();
      if (
        !/^\/(?:[^/\x00-\x1f\x7f]+\/)*[^/\x00-\x1f\x7f]+$/.test(p) ||
        p.split("/").some((s) => s === "." || s === "..") ||
        p !== source.value ||
        /[\\%*?]/.test(p) ||
        p.length > 1024 ||
        !(mode.value === "ro" || mode.value === "rw")
      ) {
        err.value =
          "请填写一个明确、规范的绝对目录，禁止根目录、相对路径和通配。";
        return;
      }
      emit("intent", {
        kind: "resource_add",
        resourceKind: "directory",
        deviceId: device.value,
        name: name.value,
        sourcePath: p,
        maxMode: mode.value,
        maxTtlSeconds: ttl.value,
      });
    } else
      emit("intent", {
        kind: "resource_add",
        resourceKind: "command",
        deviceId: device.value,
        name: name.value,
        action: "fixture-stat",
        maxMode: "once",
        maxTtlSeconds: ttl.value,
      });
  } else {
    if (
      !agent.value ||
      !agentOptions.value.some((a) => a.value === agent.value)
    ) {
      err.value = "请选择已启用 Agent。";
      return;
    }
    if (
      tab.value === "directory" &&
      (!choice.value ||
        choice.value.deviceId !== device.value ||
        choice.value.status === "disabled" ||
        !(
          mode.value === "ro" ||
          (mode.value === "rw" && choice.value.maxMode === "rw")
        ))
    ) {
      err.value = "请先选择已声明且范围匹配的目录资源。";
      return;
    }
    emit("intent", {
      kind: "access_policy_add",
      agentId: agent.value,
      deviceId: device.value,
      resourceId: tab.value === "session" ? null : resource.value,
      scope: tab.value,
      mode: tab.value === "session" ? "shell" : (mode.value as "ro" | "rw"),
      decision: decision.value,
      maxTtlSeconds: ttl.value,
    });
  }
  open.value = false;
}
const badge = (
  text: string,
  type: "info" | "warning" | "error" | "default" | "success",
) => h(NTag, { size: "small", bordered: false, type }, { default: () => text });
const btn = (id: string, fn: () => void) =>
  h(
    NButton,
    {
      type: "error",
      ghost: true,
      size: "small",
      disabled: props.busy,
      "data-testid": id,
      onClick: fn,
    },
    { default: () => "停用" },
  );
const dname = (id: string) =>
  props.devices.find((d) => d.id === id)?.name || id;
const aname = (id: string) => props.agents.find((a) => a.id === id)?.name || id;
const resCols = [
  {
    key: "name",
    title: "资源",
    width: 140,
    alwaysVisible: true,
    ellipsis: { tooltip: true },
  },
  {
    key: "status",
    title: "状态",
    width: 100,
    alwaysVisible: true,
    render: (r: Resource) =>
      r.status === "disabled"
        ? badge("已停用", "default")
        : badge("已声明", "info"),
  },
  {
    key: "device",
    title: "设备",
    width: 140,
    ellipsis: { tooltip: true },
    render: (r: Resource) => dname(r.deviceId),
  },
  {
    key: "kind",
    title: "类型",
    width: 95,
    render: (r: Resource) => (r.kind === "directory" ? "目录" : "固定动作"),
  },
  {
    key: "path",
    title: "宿主目录 / 固定动作",
    width: 220,
    ellipsis: { tooltip: true },
    render: (r: Resource) => r.sourcePath || r.action || "未报告",
  },
  {
    key: "mount",
    title: "隔离区路径",
    width: 210,
    ellipsis: { tooltip: true },
    render: (r: Resource) => r.sandboxPath || "—",
  },
  {
    key: "mode",
    title: "模式上限",
    width: 110,
    render: (r: Resource) =>
      ({ ro: "只读 RO", rw: "读写 RW", once: "单次" })[r.maxMode],
  },
  {
    key: "ttl",
    title: "最长有效期",
    width: 115,
    render: (r: Resource) => r.maxTtlSeconds + " 秒",
  },
  {
    key: "operate",
    title: "操作",
    width: 80,
    fixed: "right",
    alwaysVisible: true,
    render: (r: Resource) =>
      r.status === "disabled"
        ? "—"
        : btn("resource-disable-" + r.id, () =>
            emit("intent", { kind: "resource_delete", id: r.id }),
          ),
  },
];
const policyCols = [
  {
    key: "agent",
    title: "Agent",
    width: 132,
    alwaysVisible: true,
    ellipsis: { tooltip: true },
    render: (r: AccessPolicy) => aname(r.agentId),
  },
  {
    key: "decision",
    title: "决策",
    width: 104,
    alwaysVisible: true,
    render: (r: AccessPolicy) =>
      r.status === "disabled"
        ? badge("已停用", "default")
        : r.decision === "deny"
          ? badge("拒绝", "error")
          : r.decision === "approve"
            ? badge("逐次审批", "warning")
            : badge("明确允许", "success"),
  },
  {
    key: "device",
    title: "设备",
    width: 140,
    ellipsis: { tooltip: true },
    render: (r: AccessPolicy) => dname(r.deviceId),
  },
  {
    key: "resource",
    title: "范围",
    width: 200,
    ellipsis: { tooltip: true },
    render: (r: AccessPolicy) =>
      r.kind === "session"
        ? "隔离工作区"
        : props.resources.find((s) => s.id === r.resourceId)?.name ||
          r.resourceId ||
          "缺少资源",
  },
  {
    key: "mode",
    title: "模式",
    width: 118,
    render: (r: AccessPolicy) =>
      ({ shell: "隔离会话", ro: "只读 RO", rw: "读写 RW" })[r.mode],
  },
  {
    key: "ttl",
    title: "最长有效期",
    width: 115,
    render: (r: AccessPolicy) => r.maxTtlSeconds + " 秒",
  },
  {
    key: "operation",
    title: "操作",
    width: 80,
    fixed: "right",
    alwaysVisible: true,
    render: (r: AccessPolicy) =>
      r.status !== "enabled"
        ? "—"
        : btn("access-policy-disable-" + r.id, () =>
            emit("intent", { kind: "access_policy_delete", id: r.id }),
          ),
  },
];
</script>
<template>
  <div class="resource-stack flex-col-stretch gap-16px">
    <NAlert type="info"
      >默认拒绝。资源声明只创建控制面目录或固定动作，不能授予宿主访问；执行端须独立验证相同资源与路径。策略只覆盖明确的设备、Agent、模式和有效期。</NAlert
    >
    <NTabs v-model:value="tab" type="segment" :animated="false"
      ><NTab name="resources" data-testid="resource-tab-resources"
        >资源声明</NTab
      ><NTab name="session" data-testid="resource-tab-session">会话策略</NTab
      ><NTab name="directory" data-testid="resource-tab-directory"
        >目录策略</NTab
      ></NTabs
    >
    <ResourceTableCard
      :key="tab"
      :title="
        tab === 'resources'
          ? '资源列表'
          : tab === 'session'
            ? '隔离会话策略'
            : '目录访问策略'
      "
      :columns="tab === 'resources' ? fit(resCols) : fit(policyCols)"
      :data="tab === 'resources' ? resources : rows"
      :pagination="{
        defaultPageSize: 25,
        pageSizes: [25, 50, 100],
        showSizePicker: true,
      }"
      :loading="busy"
      :row-props="
        (r: any) => ({ 'data-testid': 'resource-policy-row-' + r.id })
      "
      @refresh="emit('refresh')"
    >
      <template #toolbar
        ><NButton
          type="primary"
          size="small"
          :disabled="busy"
          data-testid="resource-policy-create"
          @click="reset"
          >{{ tab === "resources" ? "新增声明" : "新增策略" }}</NButton
        ></template
      >
      <template #empty
        ><NEmpty description="暂无记录，未匹配策略的访问默认拒绝"
      /></template>
    </ResourceTableCard>
    <NModal
      v-model:show="open"
      preset="card"
      :title="tab === 'resources' ? '新增资源声明' : '新增访问策略'"
      :style="{ width: 'min(520px,calc(100vw - 28px))' }"
      :mask-closable="false"
      class="aag2-edit"
    >
      <NAlert v-if="err" type="error">{{ err }}</NAlert>
      <NForm label-placement="top">
        <NFormItem label="目标设备"
          ><NSelect
            v-model:value="device"
            data-testid="resource-form-device"
            :options="deviceOptions"
            placeholder="选择已信任设备"
        /></NFormItem>
        <template v-if="tab === 'resources'">
          <NFormItem label="资源类型"
            ><NSelect
              v-model:value="type"
              data-testid="resource-form-kind"
              :options="[
                { label: '目录', value: 'directory' },
                { label: '固定测试特权操作', value: 'command' },
              ]"
          /></NFormItem>
          <NFormItem label="资源名称"
            ><NInput
              v-model:value="name"
              data-testid="resource-form-name"
              placeholder="例如 documents-read"
          /></NFormItem>
          <NFormItem v-if="type === 'directory'" label="宿主目录（声明）"
            ><NInput
              v-model:value="source"
              data-testid="resource-form-source"
              placeholder="明确绝对路径，例如 /srv/aag-data/docs"
          /></NFormItem>
          <NAlert v-if="type === 'directory'" type="warning"
            >隔离区目标路径由授权服务器生成（/aag/grants/资源ID）。仅声明不挂载、不授权；设备管理员必须另行配置本地允许列表。</NAlert
          >
          <NAlert v-else type="warning"
            >仅 fixture-stat ·
            host-private-marker：查询测试标记权限位，不读取内容或执行任意命令。</NAlert
          >
        </template>
        <template v-else>
          <NFormItem label="Agent 身份"
            ><NSelect
              v-model:value="agent"
              data-testid="resource-form-agent"
              :options="agentOptions"
              placeholder="选择已启用 Agent"
          /></NFormItem>
          <NFormItem v-if="tab === 'directory'" label="已声明目录资源"
            ><NSelect
              v-model:value="resource"
              data-testid="resource-form-resource"
              :options="resourceOptions"
              placeholder="先选择确切设备及资源"
          /></NFormItem>
          <NFormItem label="决策"
            ><NSelect
              v-model:value="decision"
              data-testid="resource-form-decision"
              :options="[
                { label: '默认拒绝', value: 'deny' },
                { label: '每次审批（推荐）', value: 'approve' },
                { label: '明确允许（无需逐次批准）', value: 'allow' },
              ]"
          /></NFormItem>
          <NAlert v-if="decision === 'allow'" type="warning"
            >明确允许将跳过逐次审批。只能匹配本次指定设备、Agent
            和资源/模式；不包含宿主 shell 或任何特权操作。</NAlert
          >
        </template>
        <NFormItem label="最大模式"
          ><NSelect
            v-model:value="mode"
            data-testid="resource-form-mode"
            :options="modeOptions"
        /></NFormItem>
        <NFormItem label="最长允许有效期（秒）"
          ><NInputNumber
            v-model:value="ttl"
            data-testid="resource-form-ttl"
            :min="1"
            :max="maxTTL || 1"
            :precision="0"
        /></NFormItem>
      </NForm>
      <NSpace justify="end"
        ><NButton @click="open = false">取消</NButton
        ><NButton
          type="primary"
          :disabled="busy"
          data-testid="resource-policy-review"
          @click="submit"
          >核对后提交</NButton
        ></NSpace
      >
    </NModal>
  </div>
</template>
<style scoped>
.aag2-edit {
  max-height: calc(100dvh - 28px);
  overflow: auto;
}
</style>
