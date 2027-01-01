<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import {
  NAlert,
  NButton,
  NCheckbox,
  NConfigProvider,
  NDescriptions,
  NDescriptionsItem,
  NIcon,
  NModal,
  NSpace,
  NText,
  zhCN,
  dateZhCN,
} from "naive-ui";
import GatewayShell from "../vendor/soybean-layout/GatewayShell.vue";
import GlobalSider from "../vendor/soybean-chrome/GlobalSider.vue";
import GlobalHeader from "../vendor/soybean-chrome/GlobalHeader.vue";
import ButtonIcon from "../vendor/soybean-chrome/ButtonIcon.vue";
import UserAvatar from "../vendor/soybean-chrome/UserAvatar.vue";
import LoginPage from "../vendor/soybean-login/LoginPage.vue";
import ThemeDrawer from "../vendor/soybean-theme/ThemeDrawer.vue";
import ThemeSchemaSwitch from "../vendor/soybean-theme/ThemeSchemaSwitch.vue";
import { useSoybeanTheme } from "../vendor/soybean-theme/useSoybeanTheme";
import NotificationSettings from "../NotificationSettings.vue";
import IdentityViews from "./components/IdentityViews.vue";
import AccessViews from "./components/AccessViews.vue";
import ResourcePolicyView from "./components/ResourcePolicyView.vue";
import PrivilegeViews from "./components/PrivilegeViews.vue";
import AuditView from "./components/AuditView.vue";
import PairingSettings from "./components/PairingSettings.vue";
import {
  emptySnapshot,
  type GatewaySource,
  type Intent,
  type Snapshot,
  type WireList,
} from "./models";
import { reviewIntent, type Review } from "./intent";
const props = defineProps<{ source: GatewaySource; logoUrl: string }>();
const themeState = useSoybeanTheme(),
  { theme, themeOverrides, mode, themeSettingsOpen, toggleMode } = themeState;
const nav = [
  {
    key: "approvals",
    label: "会话管理",
    path: "M8 4h8l1 2h3v15H4V6h3l1-2Zm0 3h8m-8 8 2 2 5-5",
  },
  {
    key: "devices",
    label: "设备管理",
    path: "M4 4h16v6H4zM4 14h16v6H4zM7 7h.1M7 17h.1m4-10h6m-6 10h6",
  },
  {
    key: "agents",
    label: "Agent 身份",
    path: "M5 18v-2a4 4 0 0 1 4-4h1a4 4 0 0 1 4 4v2M9.5 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM15 12a4 4 0 0 1 0 8",
  },
  { key: "directories", label: "目录授权", path: "M3 6h7l2 3h9v11H3zM3 9H2" },
  {
    key: "policies",
    label: "资源与访问策略",
    path: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
  },
  {
    key: "privileges",
    label: "特权审批",
    path: "M12 2.75 20.5 6v5.75c0 5.1-3.17 8.1-8.5 10-5.33-1.9-8.5-4.9-8.5-10V6L12 2.75Zm-3 9.6 1.85 1.85 4.15-4.4",
  },
  {
    key: "notifications",
    label: "通知设置",
    path: "M18 8a6 6 0 0 0-12 0c0 7-3 8-3 9h18c0-1-3-2-3-9Zm-8 12a2 2 0 0 0 4 0",
  },
  {
    key: "audit",
    label: "审计日志",
    path: "M6 3h9l3 3v15H6zM14 3v5h4M9 12h6m-6 4h6",
  },
];
const glyph = (d: string) =>
  h(
    NIcon,
    { size: 20 },
    {
      default: () =>
        h(
          "svg",
          {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.65",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "aria-hidden": "true",
          },
          [h("path", { d })],
        ),
    },
  );
const menuOptions = (mobile: boolean) =>
  nav.map((item) => ({
    key: item.key,
    label: () =>
      h(
        "span",
        { "data-testid": (mobile ? "mobile-nav-" : "nav-") + item.key },
        item.label,
      ),
    icon: () => glyph(item.path),
  }));
const page = ref("approvals"),
  drawer = ref(false),
  password = ref(""),
  authState = ref<
    "checking" | "unconfigured" | "error" | "unauthenticated" | "authenticated"
  >("checking"),
  authBusy = ref(false),
  loginError = ref(""),
  snapshot = shallowRef<Snapshot>(emptySnapshot),
  busy = ref(false),
  failure = ref(""),
  info = ref(""),
  confirmed = ref(false),
  focusId = ref<string | null>(null);
const modal = shallowRef<{ intent: Intent; review: Review } | null>(null);
const currentPage = computed(
  () => nav.find((p) => p.key === page.value) || nav[0],
);
const trustedAgents = computed(() =>
  snapshot.value.agents.map((a) => ({ ...a, enabled: a.trust === "trusted" })),
);
const trustedDevices = computed(() =>
  snapshot.value.devices.map((d) => ({ ...d, enabled: d.trust === "trusted" })),
);
const fixedResources = computed(() =>
  snapshot.value.resources
    .filter(
      (r) =>
        r.kind === "command" &&
        r.action === "fixture-stat" &&
        r.status !== "disabled",
    )
    .map((r) => ({
      ...r,
      verifiedAction: true,
      parameters: { target: "host-private-marker" },
      eligibleForAllow: false,
    })),
);
const moreKeys = computed<WireList[]>(() =>
  (
    ({
      approvals: ["sessions"],
      devices: ["devices"],
      agents: ["agents"],
      directories: ["requests", "sessions", "resources", "devices", "agents"],
      policies: ["policies", "resources", "devices", "agents"],
      privileges: ["requests", "policies", "resources", "devices", "agents"],
      audit: ["audit"],
      notifications: [],
    }) as Record<string, WireList[]>
  )[page.value].filter((k) => snapshot.value.more?.includes(k)),
);
const moreLabel: Record<WireList, string> = {
  devices: "设备",
  agents: "Agent",
  sessions: "会话",
  requests: "申请",
  resources: "资源",
  policies: "策略",
  audit: "审计记录",
};
let authGeneration = 0,
  handledHash = "";
function authFailure(e: unknown) {
  const err = e as Error & { status?: number };
  if (err.status === 401) {
    authGeneration++;
    authState.value = "unauthenticated";
    snapshot.value = emptySnapshot;
    modal.value = null;
  }
  failure.value = err.message || "无法加载授权中心";
}
async function refresh() {
  if (authState.value !== "authenticated" || busy.value) return;
  busy.value = true;
  failure.value = "";
  const gen = authGeneration;
  try {
    const data = await props.source.snapshot();
    if (gen === authGeneration && authState.value === "authenticated") {
      snapshot.value = data;
      applyFocus(true);
    }
  } catch (e) {
    if (gen === authGeneration) authFailure(e);
  } finally {
    busy.value = false;
  }
}
async function loadMore(kind: WireList) {
  if (!props.source.loadMore || busy.value) return;
  busy.value = true;
  failure.value = "";
  const gen = authGeneration;
  try {
    const data = await props.source.loadMore(kind);
    if (gen === authGeneration && authState.value === "authenticated") {
      snapshot.value = data;
      applyFocus(true);
    }
  } catch (e) {
    if (gen === authGeneration) authFailure(e);
  } finally {
    busy.value = false;
  }
}
async function syncAuth() {
  if (authBusy.value) return;
  authBusy.value = true;
  const gen = ++authGeneration;
  loginError.value = "";
  authState.value = "checking";
  try {
    const res = await props.source.authStatus();
    if (gen !== authGeneration) return;
    authState.value = !res.configured
      ? "unconfigured"
      : res.authenticated
        ? "authenticated"
        : "unauthenticated";
    if (res.authenticated) await refresh();
  } catch (e) {
    if (gen === authGeneration) {
      authState.value = "error";
      loginError.value = (e as Error).message;
    }
  } finally {
    authBusy.value = false;
  }
}
async function login() {
  if (authBusy.value || !password.value) return;
  authBusy.value = true;
  loginError.value = "";
  const gen = ++authGeneration,
    pw = password.value;
  try {
    await props.source.login(pw);
    if (gen !== authGeneration) return;
    password.value = "";
    authState.value = "authenticated";
    await refresh();
  } catch (e) {
    if (gen === authGeneration) {
      password.value = "";
      authState.value = "unauthenticated";
      loginError.value = (e as Error).message;
    }
  } finally {
    authBusy.value = false;
  }
}
async function logout() {
  if (authBusy.value || busy.value) return;
  authBusy.value = true;
  const gen = ++authGeneration;
  try {
    await props.source.logout();
    if (gen === authGeneration) {
      snapshot.value = emptySnapshot;
      modal.value = null;
      confirmed.value = false;
      focusId.value = null;
      handledHash = "";
      authState.value = "unauthenticated";
      password.value = "";
      failure.value = info.value = "";
    }
  } catch (e) {
    authFailure(e);
  } finally {
    authBusy.value = false;
  }
}
function navigate(key: string) {
  if (!nav.some((n) => n.key === key)) return;
  page.value = key;
  drawer.value = false;
  focusId.value = null;
  info.value = "";
  handledHash = location.hash;
  if (/^#(device|session|request)=/.test(location.hash))
    history.replaceState(null, "", location.pathname + location.search);
}
const updateHash = () => applyFocus(true);
onMounted(() => {
  window.addEventListener("hashchange", updateHash);
  syncAuth();
});
onBeforeUnmount(() => window.removeEventListener("hashchange", updateHash));
function applyFocus(announce: boolean) {
  if (authState.value !== "authenticated" || handledHash === location.hash)
    return;
  const match = /^#(device|session|request)=([a-f0-9]{32})$/.exec(
    location.hash,
  );
  if (!match) return;
  const [, kind, id] = match;
  const found =
    kind === "device"
      ? snapshot.value.devices.find((r) => r.id === id)
      : kind === "session"
        ? snapshot.value.sessions.find((r) => r.id === id)
        : snapshot.value.directoryGrants.find((r) => r.id === id) ||
          snapshot.value.privilegeRequests.find((r) => r.id === id);
  if (!found) {
    if (announce)
      info.value = "通知指向的记录不在已加载列表，可能已过期或需要加载更多。";
    return;
  }
  if (kind === "device") page.value = "devices";
  else if (kind === "session") page.value = "approvals";
  else
    page.value = snapshot.value.directoryGrants.some((r) => r.id === id)
      ? "directories"
      : "privileges";
  focusId.value = id;
  drawer.value = false;
  handledHash = location.hash;
}
function begin(cmd: Intent) {
  if (busy.value || failure.value || authState.value !== "authenticated")
    return;
  try {
    modal.value = {
      intent: structuredClone(cmd),
      review: reviewIntent(snapshot.value, cmd),
    };
    confirmed.value = false;
    info.value = "";
  } catch (e) {
    failure.value = (e as Error).message;
  }
}
function close() {
  if (!busy.value) {
    modal.value = null;
    confirmed.value = false;
  }
}
async function decide() {
  const current = modal.value;
  if (
    !current ||
    !confirmed.value ||
    busy.value ||
    authState.value !== "authenticated" ||
    failure.value
  )
    return;
  const gen = authGeneration;
  try {
    if (
      JSON.stringify(reviewIntent(snapshot.value, current.intent)) !==
      JSON.stringify(current.review)
    )
      throw Error("申请内容已改变，请关闭后重新核对。");
    busy.value = true;
    await props.source.perform(current.intent);
    if (gen !== authGeneration) return;
    modal.value = null;
    confirmed.value = false;
    info.value =
      current.intent.kind === "session_decision" &&
      current.intent.decision === "revoke"
        ? "授权中心已撤销会话许可；执行端停止结果以主机回执为准。"
        : props.source.fixture
          ? "已更新隔离模拟记录；未触及真实设备。"
          : "授权中心已接收变更，已重新加载服务器状态。";
  } catch (e) {
    authFailure(e);
    return;
  } finally {
    busy.value = false;
  }
  await refresh();
}
async function notifyApi(path: string, payload?: unknown) {
  try {
    return await props.source.notifications(path, payload);
  } catch (e) {
    if ((e as any).status === 401) authFailure(e);
    throw e;
  }
}
</script>
<template>
  <NConfigProvider
    :theme="theme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <template v-if="authState !== 'authenticated'">
      <LoginPage
        v-model:password="password"
        :auth-state="authState"
        :auth-busy="authBusy"
        :login-error="loginError"
        :theme-color="themeState.settings.value.themeColor"
        :theme-schema="mode"
        :dark-mode="themeState.darkMode.value"
        @submit="login"
        @retry="syncAuth"
        @switch-theme="toggleMode"
      >
        <template #logo
          ><img class="aag-brand-logo" :src="logoUrl" alt=""
        /></template>
      </LoginPage>
      <aside
        v-if="source.fixture"
        class="aag2-demo-login"
        data-testid="aag2-fixture-note"
      >
        <strong>隔离界面演示</strong> · 仅模拟记录 · 请勿输入真实密码
      </aside>
    </template>
    <div v-else class="app-shell" data-testid="aag2-dashboard">
      <GatewayShell v-model:drawer-open="drawer">
        <template #sider="{ mobile, collapsed }"
          ><GlobalSider
            :collapsed="collapsed && !mobile"
            :value="page"
            :options="menuOptions(mobile)"
            @navigate="navigate"
            ><template #logo
              ><img
                class="aag-brand-logo"
                :src="logoUrl"
                alt="" /></template></GlobalSider
        ></template>
        <template #header="{ mobile }"
          ><GlobalHeader :mobile="mobile" :page-label="currentPage.label">
            <template #page-icon
              ><component :is="() => glyph(currentPage.path)"
            /></template>
            <ButtonIcon
              tooltip-content="刷新"
              :loading="busy"
              data-testid="aag2-refresh"
              aria-label="刷新"
              @click="refresh"
              ><component
                :is="
                  () => glyph('M20.5 12a8.5 8.5 0 1 1-2.6-6.1L21 9m0-6v6h-6')
                "
            /></ButtonIcon>
            <ThemeSchemaSwitch :theme-schema="mode" @switch="toggleMode" />
            <ButtonIcon
              tooltip-content="主题与界面设置"
              aria-label="主题与界面设置"
              @click="themeSettingsOpen = true"
              ><component
                :is="
                  () =>
                    glyph(
                      'M10 3h4l.5 2.5 2 1.1 2-.8 2 3.5-1.8 1.6v2.4l1.8 1.6-2 3.5-2.3-.9-1.8 1.1L14 21h-4l-.5-2.5-1.8-1.1L5.4 18.3l-2-3.5 1.8-1.6v-2.4L3.4 9.2l2-3.5 2.3.9 1.8-1.1L10 3Zm2 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
                    )
                "
            /></ButtonIcon>
            <UserAvatar
              :busy="authBusy || busy"
              @logout="logout"
            /> </GlobalHeader
        ></template>
        <div class="soy-global-content">
          <h1 class="soy-page-title">{{ currentPage.label }}</h1>
          <NAlert
            v-if="source.fixture"
            type="warning"
            :show-icon="false"
            class="aag2-status"
            >隔离界面演示 ·
            模拟数据；无法连接真实主机、执行命令或发送推送。</NAlert
          >
          <NAlert v-if="failure" type="error" class="aag2-status"
            >状态未确认：{{ failure }}。请刷新核对后再继续。</NAlert
          >
          <NAlert
            v-if="info"
            type="info"
            class="aag2-status"
            closable
            @close="info = ''"
            >{{ info }}</NAlert
          >
          <div
            v-if="page === 'devices'"
            class="resource-stack flex-col-stretch gap-16px"
          >
            <PairingSettings
              :source="source"
              :busy="busy || !!failure"
            /><IdentityViews
              kind="devices"
              :devices="snapshot.devices"
              :agents="snapshot.agents"
              :busy="busy || !!failure"
              :focus-id="focusId"
              @refresh="refresh"
              @intent="begin"
            />
          </div>
          <IdentityViews
            v-else-if="page === 'agents'"
            kind="agents"
            :agents="snapshot.agents"
            :devices="snapshot.devices"
            :busy="busy || !!failure"
            @refresh="refresh"
            @intent="begin"
          />
          <AccessViews
            v-else-if="page === 'approvals' || page === 'directories'"
            :key="page"
            :kind="page === 'approvals' ? 'sessions' : 'directories'"
            :sessions="snapshot.sessions"
            :grants="snapshot.directoryGrants"
            :agents="snapshot.agents"
            :devices="snapshot.devices"
            :busy="busy || !!failure"
            :focus-id="focusId"
            @refresh="refresh"
            @intent="begin"
          />
          <ResourcePolicyView
            v-else-if="page === 'policies'"
            :resources="snapshot.resources"
            :policies="snapshot.accessPolicies"
            :agents="snapshot.agents"
            :devices="snapshot.devices"
            :busy="busy || !!failure"
            @refresh="refresh"
            @intent="begin"
          />
          <PrivilegeViews
            v-else-if="page === 'privileges'"
            :requests="snapshot.privilegeRequests"
            :policies="snapshot.privilegePolicies"
            :devices="trustedDevices"
            :agents="trustedAgents"
            :eligible-command-resources="fixedResources"
            :busy="busy || !!failure"
            :focus-id="focusId"
            @refresh="refresh"
            @intent="begin"
          />
          <NotificationSettings
            v-else-if="page === 'notifications'"
            :api="notifyApi"
            :locked="busy || !!failure"
          />
          <AuditView
            v-else
            :rows="snapshot.audit"
            :busy="busy || !!failure"
            @refresh="refresh"
          />
          <NSpace v-if="moreKeys.length" class="aag2-more"
            ><NText depth="3">已加载最新记录，仍有更早数据。</NText
            ><NButton
              v-for="key in moreKeys"
              :key="key"
              size="small"
              :disabled="busy"
              @click="loadMore(key)"
              >加载更多{{ moreLabel[key] }}</NButton
            ></NSpace
          >
        </div>
      </GatewayShell>
      <ThemeDrawer :controller="themeState" />
    </div>
    <NModal
      :show="!!modal"
      preset="card"
      :title="modal?.review.title || ''"
      :style="{ width: 'min(540px,calc(100vw - 28px))' }"
      class="aag2-review"
      :mask-closable="false"
      :closable="!busy"
      @update:show="
        (v) => {
          if (!v) close();
        }
      "
    >
      <div
        v-if="modal"
        class="aag2-review-scroll"
        tabindex="0"
        aria-label="操作范围（可滚动）"
      >
        <NAlert :type="modal.review.danger ? 'warning' : 'info'">{{
          modal.review.warning
        }}</NAlert>
        <NDescriptions
          class="aag2-review-data"
          :column="1"
          label-placement="left"
          bordered
          ><NDescriptionsItem
            v-for="row in modal.review.rows"
            :key="row[0]"
            :label="row[0]"
            ><span class="aag2-code">{{ row[1] }}</span></NDescriptionsItem
          ></NDescriptions
        >
      </div>
      <template v-if="modal" #footer>
        <NCheckbox v-model:checked="confirmed" data-testid="aag2-confirm-scope"
          >我已核对上面的身份、设备和操作范围。</NCheckbox
        >
        <NSpace justify="end" class="aag2-review-actions"
          ><NButton :disabled="busy" data-testid="aag2-cancel" @click="close"
            >取消</NButton
          ><NButton
            :disabled="!confirmed || !!failure"
            :loading="busy"
            :type="modal.review.danger ? 'error' : 'primary'"
            data-testid="aag2-confirm"
            @click="decide"
            >确认{{ modal.review.title }}</NButton
          ></NSpace
        >
      </template>
    </NModal>
  </NConfigProvider>
</template>
<style>
.aag2-demo-login {
  position: fixed;
  z-index: 10;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 8px;
  text-align: center;
  font-size: 12px;
  background: rgba(17, 21, 83, 0.93);
  color: white;
}
.aag2-status {
  margin-bottom: 12px;
}
.aag2-more {
  margin: 12px 0;
}
.aag2-review.n-card {
  display: flex;
  max-height: calc(100dvh - 28px);
  overflow: hidden;
}
.aag2-review .n-card__content {
  flex: 1 1 auto !important;
  overflow: auto;
  min-height: 0;
}
.aag2-review-scroll {
  max-height: calc(100dvh - 252px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aag2-review .n-card__footer {
  flex-shrink: 0;
}
@media (max-width: 639px) {
  .aag2-review .n-descriptions-table-header {
    width: 88px;
    word-break: keep-all;
    overflow-wrap: normal;
  }
  .aag2-review .n-button {
    white-space: normal;
    max-width: 100%;
    height: auto;
    min-height: 32px;
  }
}

.aag2-review-data {
  margin: 12px 0;
}
.aag2-code {
  overflow-wrap: anywhere;
  user-select: text;
}
.aag2-review-actions {
  margin-top: 16px;
}
</style>
