<script setup>
import { computed, h, onMounted, onBeforeUnmount, ref, shallowRef } from "vue";
import {
  NConfigProvider,
  NButton,
  NCard,
  NMenu,
  NTag,
  NInput,
  NForm,
  NFormItem,
  NModal,
  NAlert,
  NEmpty,
  NSpin,
  NIcon,
  NDivider,
  zhCN,
  dateZhCN,
} from "naive-ui";

const themeOverrides = {
  common: {
    primaryColor: "#335bd6",
    primaryColorHover: "#456ee4",
    primaryColorPressed: "#244abc",
    primaryColorSuppl: "#456ee4",
    borderRadius: "9px",
    fontWeightStrong: "650",
    errorColor: "#bd3737",
    successColor: "#157756",
    warningColor: "#b46a08",
  },
  Card: { borderRadius: "13px", paddingMedium: "22px" },
  Button: { heightLarge: "44px" },
};

const icons = {
  shield:
    "M12 2.75 20.5 6v5.75c0 5.1-3.17 8.1-8.5 10-5.33-1.9-8.5-4.9-8.5-10V6L12 2.75Zm-3 9.6 1.85 1.85 4.15-4.4",
  approvals: "M8 4h8l1 2h3v15H4V6h3l1-2Zm0 3h8m-8 8 2 2 5-5",
  agents:
    "M5 18v-2a4 4 0 0 1 4-4h1a4 4 0 0 1 4 4v2M9.5 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM15 12a4 4 0 0 1 4 4v2m-4-14a3.5 3.5 0 0 1 0 6.5",
  devices: "M4 4h16v6H4zM4 14h16v6H4zM7 7h.1M7 17h.1m4-10h6m-6 10h6",
  audit: "M6 3h9l3 3v15H6zM14 3v5h4M9 12h6m-6 4h6",
  refresh: "M20.5 12a8.5 8.5 0 1 1-2.6-6.1L21 9m0-6v6h-6",
  logout: "M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4",
  plus: "M12 5v14M5 12h14",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Zm0 4v5l3 2",
};
const glyph = (name) =>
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
          [h("path", { d: icons[name] })],
        ),
    },
  );
const navItems = [
  {
    key: "approvals",
    label: "授权审批",
    short: "审批",
    icon: "approvals",
    description: "查看并审核 Agent 对设备的操作申请。",
  },
  {
    key: "agents",
    label: "Agent 身份",
    short: "Agent",
    icon: "agents",
    description: "集中维护 Agent 的公钥和启用状态。",
  },
  {
    key: "devices",
    label: "设备管理",
    short: "设备",
    icon: "devices",
    description: "登记执行端，并单独控制每台设备的访问。",
  },
  {
    key: "audit",
    label: "审计日志",
    short: "审计",
    icon: "audit",
    description: "查看最近 100 条授权相关事件。",
  },
];
const menuOptions = navItems.map((i) => ({
  key: i.key,
  label: () => h("span", { "data-testid": "nav-" + i.key }, i.label),
  icon: () => glyph(i.icon),
}));
const page = ref("approvals");
const currentPage = computed(() => navItems.find((i) => i.key === page.value));
function navigate(key) {
  if (navItems.some((i) => i.key === key)) page.value = key;
}

const authState = ref("checking");
const password = ref("");
const loginError = ref("");
const authBusy = ref(false);
const logoutBusy = ref(false);
let csrf = "",
  epoch = 0,
  refreshSeq = 0,
  timer,
  clockTimer;
const dashboard = shallowRef(null);
const stateBusy = ref(false);
const stateError = ref("");
const notice = ref("");
const refreshedAt = ref(null);
const serverClock = ref(0);
let serverSample = 0,
  browserSample = 0;

const actionOpen = ref(false),
  actionBusy = ref(false),
  actionError = ref("");
const plannedAction = shallowRef(null);
const agentOpen = ref(false),
  agentBusy = ref(false),
  agentError = ref("");
const agentForm = ref({ id: "", pub: "" });
const deviceOpen = ref(false),
  deviceBusy = ref(false),
  deviceError = ref("");
const deviceName = ref("");
const enrollment = shallowRef(null);
const enrollmentOpen = ref(false);
const copied = ref(false);
const copyError = ref("");

function clearSession() {
  epoch++;
  refreshSeq++;
  csrf = "";
  dashboard.value = null;
  stateBusy.value = false;
  stateError.value = "";
  refreshedAt.value = null;
  notice.value = "";
  password.value = "";
  page.value = "approvals";
  actionOpen.value = false;
  plannedAction.value = null;
  actionError.value = "";
  actionBusy.value = false;
  agentOpen.value = false;
  agentForm.value = { id: "", pub: "" };
  agentError.value = "";
  agentBusy.value = false;
  deviceOpen.value = false;
  deviceName.value = "";
  deviceError.value = "";
  deviceBusy.value = false;
  closeEnrollment();
}
function setAuth(state, message = "") {
  clearSession();
  authState.value = state;
  loginError.value = message;
}
function establishSession(j) {
  if (typeof j.csrf !== "string" || !j.csrf)
    throw new Error("服务返回了无效的登录状态，请重新检查。");
  clearSession();
  csrf = j.csrf;
  authState.value = "authenticated";
  loginError.value = "";
}
// The server's validated management prefix is provided only by the console
// document. No absolute public admin location is built into the JavaScript.
const adminBase = document.querySelector(
  'meta[name="aag-admin-path"]',
)?.content;
if (
  !adminBase ||
  adminBase.trim() !== adminBase ||
  !/^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(adminBase)
)
  throw Error("Invalid management document.");
async function api(path, payload) {
  const rev = epoch,
    mutate = payload !== undefined,
    admin = path.startsWith("/admin/");
  const headers = {};
  if (mutate) headers["Content-Type"] = "application/json";
  if (mutate && (admin || path === "/auth/logout")) {
    if (!csrf) throw Object.assign(new Error("请先登录。"), { expired: true });
    headers["X-AAG-CSRF"] = csrf;
  }
  let r;
  try {
    r = await fetch(adminBase + path, {
      method: mutate ? "POST" : "GET",
      headers,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...(mutate ? { body: JSON.stringify(payload) } : {}),
    });
  } catch {
    throw new Error("无法连接服务，请检查网络后重试。");
  }
  if (rev !== epoch)
    throw Object.assign(new Error("请求所属会话已结束。"), { expired: true });
  if (!r.ok) {
    const e = Object.assign(new Error("操作未完成（" + r.status + "）。"), {
      status: r.status,
    });
    if ((admin || path === "/auth/logout") && r.status === 401) {
      setAuth("login", "登录已失效，请重新登录。");
      e.expired = true;
    }
    if (r.status === 429) {
      const retry = Number(r.headers.get("Retry-After"));
      const minutes =
        Number.isInteger(retry) && retry > 0 && retry <= 900
          ? Math.ceil(retry / 60)
          : 15;
      e.message = "尝试次数过多，请 " + minutes + " 分钟后再试。";
    } else if (admin && r.status === 409)
      e.message = "状态已变化或对象已存在，请刷新后确认。";
    else if (admin && r.status === 400) e.message = "输入格式不正确，请检查。";
    else if (admin && r.status === 403)
      e.message = "授权校验失败，请退出后重新登录。";
    else if (r.status === 503) e.message = "授权中心尚未配置或暂不可用。";
    throw e;
  }
  if (r.status === 204) return {};
  try {
    return await r.json();
  } catch {
    throw new Error("服务返回了无效数据，请重试。");
  }
}
function asMessage(e) {
  return e instanceof Error ? e.message : "操作未完成，请重试。";
}
async function syncAuth() {
  if (authBusy.value) return;
  authBusy.value = true;
  setAuth("checking");
  try {
    const j = await api("/auth/status");
    if (
      typeof j.configured !== "boolean" ||
      typeof j.authenticated !== "boolean"
    )
      throw new Error("服务返回了无效的登录状态。");
    if (!j.configured) setAuth("unconfigured");
    else if (j.authenticated) {
      establishSession(j);
      await refresh();
    } else setAuth("login");
  } catch (e) {
    if (!e.expired) setAuth("error", asMessage(e));
  } finally {
    authBusy.value = false;
  }
}
async function login() {
  if (authBusy.value || !password.value) return;
  authBusy.value = true;
  loginError.value = "";
  const payload = { password: password.value };
  password.value = "";
  let recheck = false;
  try {
    const j = await api("/auth/login", payload);
    if (j.ok !== true) throw new Error("服务返回了无效的登录结果。");
    establishSession(j);
    await refresh();
  } catch (e) {
    if (!e.expired) {
      if (e.status === 401 || e.status === 403)
        loginError.value = "管理员密码错误，请重试。";
      else if (e.status === 503) recheck = true;
      else loginError.value = asMessage(e);
    }
  } finally {
    payload.password = "";
    authBusy.value = false;
  }
  if (recheck) await syncAuth();
}
async function logout() {
  if (logoutBusy.value || !csrf) return;
  logoutBusy.value = true;
  stateError.value = "";
  notice.value = "";
  try {
    await api("/auth/logout", {});
    setAuth("login", "已退出登录。");
  } catch (e) {
    if (!e.expired)
      stateError.value = "无法确认退出登录，请重试。 " + asMessage(e);
  } finally {
    logoutBusy.value = false;
  }
}
async function refresh() {
  if (!csrf || logoutBusy.value || stateBusy.value) return;
  const rev = epoch,
    seq = ++refreshSeq;
  stateBusy.value = true;
  try {
    const j = await api("/admin/state");
    if (rev !== epoch || seq !== refreshSeq || logoutBusy.value) return;
    if (
      !Array.isArray(j.agents) ||
      !Array.isArray(j.devices) ||
      !Array.isArray(j.requests) ||
      !Array.isArray(j.audit) ||
      !Number.isFinite(j.now)
    )
      throw new Error("服务返回了无效的授权列表。");
    dashboard.value = j;
    serverSample = j.now;
    browserSample = performance.now();
    serverClock.value = j.now;
    refreshedAt.value = new Date();
    stateError.value = "";
  } catch (e) {
    if (rev === epoch && !e.expired) stateError.value = asMessage(e);
  } finally {
    if (rev === epoch && seq === refreshSeq) stateBusy.value = false;
  }
}
async function refreshAfterMutation() {
  // Wait for an earlier poll only briefly, then replace its generation so a
  // stale response cannot overwrite the mutation result.
  refreshSeq++;
  stateBusy.value = false;
  await refresh();
}
function checkClock() {
  if (dashboard.value)
    serverClock.value =
      serverSample +
      Math.max(0, Math.floor((performance.now() - browserSample) / 1000));
  if (enrollment.value && Date.now() >= enrollment.value.expires) {
    closeEnrollment();
    notice.value = "注册码已过期，可重新生成。";
  }
}
function onPageShow(e) {
  if (e.persisted) syncAuth();
}
onMounted(() => {
  syncAuth();
  timer = setInterval(() => {
    if (authState.value === "authenticated" && !document.hidden) refresh();
  }, 15000);
  clockTimer = setInterval(checkClock, 1000);
  window.addEventListener("pageshow", onPageShow);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  clearInterval(clockTimer);
  window.removeEventListener("pageshow", onPageShow);
  clearSession();
});

const agents = computed(() => dashboard.value?.agents ?? []);
const devices = computed(() => dashboard.value?.devices ?? []);
const requests = computed(() => dashboard.value?.requests ?? []);
const audit = computed(() => dashboard.value?.audit ?? []);
const live = (g) => g.until > serverClock.value;
const usable = (g) =>
  Boolean(
    agents.value.find((a) => a.id === g.agent)?.enabled &&
      devices.value.find((d) => d.id === g.device)?.enabled &&
      devices.value.find((d) => d.id === g.device)?.enrolled,
  );
const pending = computed(() =>
  requests.value.filter((g) => g.state === "pending" && live(g)),
);
const history = computed(() =>
  requests.value.filter((g) => g.state !== "pending" || !live(g)),
);
const active = computed(() =>
  requests.value.filter((g) => g.state === "allowed" && live(g) && usable(g)),
);
const formatTime = (t) =>
  Number.isFinite(t)
    ? new Date(t * 1000).toLocaleString("zh-CN", { hour12: false })
    : "—";
const remaining = (g) => Math.max(0, Math.floor(g.until - serverClock.value));
const remainingText = (g) => {
  const sec = remaining(g);
  return sec >= 60
    ? Math.floor(sec / 60) + " 分 " + (sec % 60) + " 秒"
    : sec + " 秒";
};
function actionLabel(a) {
  return a === "login"
    ? "SSH 状态查询"
    : a === "root-status"
      ? "单次特权验证"
      : "未知动作";
}
function actionDetails(a) {
  return a === "login"
    ? "批准后 5 分钟内允许发起 SSH，只能执行固定状态查询，不能交互式登录或转发。"
    : a === "root-status"
      ? "批准后 60 秒内可执行一次固定的 /usr/bin/id -u 验证，不提供任意 root 命令。"
      : "未识别的操作。";
}
function grantStatus(g) {
  if (g.state === "pending")
    return live(g) ? ["待审批", "warning"] : ["申请已过期", "default"];
  if (g.state === "allowed")
    return !live(g)
      ? ["已过期", "default"]
      : !usable(g)
        ? ["身份或设备不可用", "warning"]
        : ["已批准", "success"];
  return (
    {
      denied: ["已拒绝", "error"],
      revoked: ["已撤销", "default"],
      consumed: ["已消耗", "info"],
      expired: ["已过期", "default"],
    }[g.state] || [g.state, "default"]
  );
}
const stats = computed(() => [
  {
    label: "待审批",
    value: dashboard.value ? pending.value.length : "—",
    suffix: "项请求",
    class: "amber",
  },
  {
    label: "近期有效许可",
    value: dashboard.value ? active.value.length : "—",
    suffix: "项许可",
    class: "green",
  },
  {
    label: "已注册并启用设备",
    value: dashboard.value
      ? devices.value.filter((d) => d.enrolled && d.enabled).length
      : "—",
    suffix: "台设备",
    class: "blue",
  },
]);

function planGrant(g, decision) {
  const labels = { allow: "批准申请", deny: "拒绝申请", revoke: "撤销许可" };
  const description =
    decision === "allow"
      ? actionDetails(g.action)
      : decision === "deny"
        ? "拒绝后，本次申请不会获得许可。"
        : "撤销后将禁止使用该许可建立新 SSH 认证或消费特权操作；已有连接不会被自动断开。";
  plannedAction.value = {
    title: labels[decision],
    subject: g.agent + " → " + g.device,
    operation: actionLabel(g.action),
    description,
    type: decision === "allow" ? "primary" : "error",
    route: "/admin/decision",
    payload: { id: g.id, decision },
  };
  actionError.value = "";
  actionOpen.value = true;
}
function planToggle(kind, f) {
  const enabled = !Boolean(f.enabled);
  plannedAction.value = {
    title: enabled ? "重新启用" : "停用访问",
    subject: f.id,
    operation: kind === "agent" ? "Agent 身份" : "设备",
    type: enabled ? "primary" : "error",
    description: enabled
      ? "允许该对象参与新的授权检查；仍需符合当前审批规则。"
      : "停用后拒绝新的授权检查；已建立的 SSH 连接不会被自动终止。",
    route: "/admin/enable",
    payload: { id: f.id, kind, enabled },
  };
  actionError.value = "";
  actionOpen.value = true;
}
function closeAction() {
  if (actionBusy.value) return;
  actionOpen.value = false;
  plannedAction.value = null;
  actionError.value = "";
}
async function confirmAction() {
  if (actionBusy.value || !plannedAction.value || !csrf) return;
  actionBusy.value = true;
  actionError.value = "";
  const item = plannedAction.value,
    rev = epoch;
  try {
    await api(item.route, item.payload);
    if (rev !== epoch) return;
    actionOpen.value = false;
    plannedAction.value = null;
    notice.value = "已" + item.title.replace(/^重新/, "") + "。";
    await refreshAfterMutation();
  } catch (e) {
    if (!e.expired && rev === epoch) actionError.value = asMessage(e);
  } finally {
    if (rev === epoch) actionBusy.value = false;
  }
}
const validName = (s) => /^[a-z][a-z0-9-]{0,47}$/.test(s);
function openAgent() {
  agentError.value = "";
  agentForm.value = { id: "", pub: "" };
  agentOpen.value = true;
}
async function saveAgent() {
  if (agentBusy.value) return;
  const p = agentForm.value;
  if (!validName(p.id)) {
    agentError.value = "名称为 1–48 个小写字母、数字或连字符，必须以字母开头。";
    return;
  }
  if (!/^ssh-ed25519\s+[A-Za-z0-9+/]{68}(?:\s+[^\r\n]*)?$/.test(p.pub.trim())) {
    agentError.value = "请输入单行 OpenSSH Ed25519 公钥（ssh-ed25519 AAAA…）。";
    return;
  }
  agentBusy.value = true;
  agentError.value = "";
  const rev = epoch;
  try {
    await api("/admin/agent", { id: p.id, pub: p.pub.trim() });
    if (rev !== epoch) return;
    agentOpen.value = false;
    agentForm.value = { id: "", pub: "" };
    notice.value = "Agent 身份已登记。";
    await refreshAfterMutation();
  } catch (e) {
    if (!e.expired && rev === epoch) agentError.value = asMessage(e);
  } finally {
    if (rev === epoch) agentBusy.value = false;
  }
}
function openDevice(id = "") {
  deviceError.value = "";
  deviceName.value = id;
  deviceOpen.value = true;
}
async function saveDevice() {
  if (deviceBusy.value) return;
  if (!validName(deviceName.value)) {
    deviceError.value =
      "设备名称为 1–48 个小写字母、数字或连字符，必须以字母开头。";
    return;
  }
  deviceBusy.value = true;
  deviceError.value = "";
  const rev = epoch;
  try {
    const j = await api("/admin/device", { id: deviceName.value });
    if (rev !== epoch) return;
    if (typeof j.token !== "string" || !j.token || !Number.isFinite(j.ttl))
      throw new Error("注册码响应异常，请重新生成。");
    deviceOpen.value = false;
    openEnrollment(j.id, j.token, j.ttl);
    notice.value = "设备注册码已生成。";
    await refreshAfterMutation();
  } catch (e) {
    if (!e.expired && rev === epoch) deviceError.value = asMessage(e);
  } finally {
    if (rev === epoch) deviceBusy.value = false;
  }
}
function openEnrollment(id, token, ttl) {
  closeEnrollment();
  enrollment.value = { id, token, expires: Date.now() + ttl * 1000, ttl };
  enrollmentOpen.value = true;
}
function closeEnrollment() {
  enrollmentOpen.value = false;
  enrollment.value = null;
  copied.value = false;
  copyError.value = "";
}
async function copyEnrollment() {
  if (!enrollment.value) return;
  try {
    await navigator.clipboard.writeText(enrollment.value.token);
    copied.value = true;
  } catch {
    copyError.value = "无法访问剪贴板，请长按或选中注册码手动复制。";
  }
}
</script>

<template>
  <NConfigProvider
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <div v-if="authState !== 'authenticated'" class="auth-shell">
      <div class="auth-wrap">
        <div class="auth-brand">
          <div class="brand-mark">
            <component :is="() => glyph('shield')" />
          </div>
          <span>Agent Access Gateway</span>
        </div>
        <NCard :bordered="false" class="auth-card">
          <p class="eyebrow">安全授权中心</p>
          <h1>
            {{
              authState === "checking"
                ? "正在检查登录状态"
                : authState === "unconfigured"
                  ? "管理员密码未配置"
                  : authState === "error"
                    ? "暂时无法连接"
                    : "管理员登录"
            }}
          </h1>
          <p class="muted">控制设备访问与审批，不转发 SSH 或操作数据。</p>
          <NSpin
            v-if="authState === 'checking'"
            size="small"
            class="auth-checking"
          />
          <template v-else-if="authState === 'unconfigured'">
            <NAlert
              type="warning"
              title="服务已锁定"
              :show-icon="true"
              data-testid="auth-unconfigured"
            >
              请在 Cloudflare Worker 的 Settings → Variables and Secrets 中添加
              <code>ADMIN_PASSWORD</code> Secret（建议使用至少 16
              个字符的长密码），保存并部署后重新检查。
              此页面不会创建或修改管理员账户。
            </NAlert>
            <NButton
              block
              type="primary"
              size="large"
              data-testid="auth-retry"
              :loading="authBusy"
              @click="syncAuth"
              >重新检查</NButton
            >
          </template>
          <template v-else-if="authState === 'error'">
            <NAlert type="error" data-testid="login-note" role="alert">{{
              loginError
            }}</NAlert>
            <NButton
              block
              type="primary"
              size="large"
              data-testid="auth-retry"
              @click="syncAuth"
              >重新检查</NButton
            >
          </template>
          <NForm v-else @submit.prevent="login" class="auth-form">
            <NFormItem label="管理员密码" :show-feedback="false">
              <NInput
                v-model:value="password"
                type="password"
                show-password-on="click"
                placeholder="输入管理员密码"
                size="large"
                :input-props="{
                  autocomplete: 'current-password',
                  'aria-label': '管理员密码',
                  'data-testid': 'login-password',
                }"
                :disabled="authBusy"
              />
            </NFormItem>
            <NAlert
              v-if="loginError"
              :type="loginError === '已退出登录。' ? 'info' : 'warning'"
              data-testid="login-note"
              role="status"
              >{{ loginError }}</NAlert
            >
            <NButton
              block
              type="primary"
              attr-type="submit"
              size="large"
              :loading="authBusy"
              :disabled="!password || authBusy"
              data-testid="login-submit"
              >登录授权台</NButton
            >
          </NForm>
        </NCard>
        <p class="auth-footer">独立设备身份 · 最小权限 · 可撤销授权</p>
      </div>
    </div>

    <div v-else class="app-shell" data-testid="dashboard">
      <aside class="sidebar">
        <div class="sidebar-brand">
          <div class="brand-mark small">
            <component :is="() => glyph('shield')" />
          </div>
          <div><strong>Agent Access</strong><small>授权中心</small></div>
        </div>
        <div class="sidebar-label">工作台</div>
        <NMenu
          :options="menuOptions"
          :value="page"
          :indent="16"
          @update:value="navigate"
        />
        <div class="sidebar-footer">
          <span class="indicator"></span><span>管理员会话</span>
        </div>
      </aside>

      <div class="workspace">
        <header class="topbar">
          <div class="breadcrumb">
            <strong>授权中心</strong><span>/</span>{{ currentPage.label }}
          </div>
          <div class="header-actions">
            <NButton
              quaternary
              size="small"
              :loading="stateBusy"
              @click="refresh"
              data-testid="refresh"
              aria-label="刷新"
              ><template #icon
                ><component :is="() => glyph('refresh')" /></template
              ><span class="wide-label">刷新</span></NButton
            >
            <NDivider vertical />
            <NButton
              quaternary
              size="small"
              :loading="logoutBusy"
              @click="logout"
              data-testid="logout"
              aria-label="退出登录"
              ><template #icon
                ><component :is="() => glyph('logout')" /></template
              ><span class="wide-label">退出</span></NButton
            >
          </div>
        </header>

        <main class="content">
          <div class="page-heading">
            <div>
              <p class="eyebrow">设备权限管理</p>
              <h1>{{ currentPage.label }}</h1>
              <p class="muted">{{ currentPage.description }}</p>
            </div>
            <div
              class="last-update"
              :class="{ stale: !!stateError }"
              role="status"
            >
              <span class="indicator"></span
              >{{
                !refreshedAt
                  ? "等待同步"
                  : stateError
                    ? "状态可能已变化"
                    : "已同步"
              }}<span v-if="refreshedAt">{{
                refreshedAt.toLocaleTimeString("zh-CN", { hour12: false })
              }}</span>
            </div>
          </div>
          <NAlert
            v-if="stateError"
            type="error"
            role="alert"
            data-testid="state-error"
            :show-icon="true"
            class="feedback"
            >{{ stateError }}</NAlert
          >
          <NAlert
            v-if="notice"
            type="success"
            closable
            @close="notice = ''"
            class="feedback"
            role="status"
            >{{ notice }}</NAlert
          >
          <NCard v-if="!dashboard" :bordered="true" class="section-card">
            <div class="loading-panel">
              <NSpin v-if="stateBusy" />
              <p>
                {{
                  stateBusy ? "正在同步授权数据…" : "暂无可显示的数据，请刷新。"
                }}
              </p>
              <NButton v-if="!stateBusy" @click="refresh">重新加载</NButton>
            </div>
          </NCard>

          <template v-else-if="page === 'approvals'">
            <div class="stats-grid">
              <NCard
                v-for="stat in stats"
                :key="stat.label"
                class="stat-card"
                :bordered="false"
                ><div class="stat-label">
                  <span :class="['stat-dot', stat.class]"></span
                  >{{ stat.label }}
                </div>
                <div class="stat-value">
                  {{ stat.value }} <small>{{ stat.suffix }}</small>
                </div></NCard
              >
            </div>
            <NCard :bordered="false" class="section-card">
              <template #header
                ><div class="section-title">
                  待审批
                  <NTag :bordered="false" type="warning" size="small"
                    >{{ pending.length }} 项</NTag
                  >
                </div></template
              >
              <template #header-extra
                ><span class="section-meta"
                  >仅显示尚未失效的申请</span
                ></template
              >
              <NEmpty
                v-if="!pending.length"
                description="目前没有待审批请求"
                class="empty-state"
                ><template #extra>有新申请时，会在这里显示。</template></NEmpty
              >
              <div
                v-for="g in pending"
                :key="g.id"
                class="record"
                :data-testid="'grant-' + g.id"
              >
                <div class="record-main">
                  <div class="record-head">
                    <strong
                      >{{ g.agent }} <span class="arrow">→</span>
                      {{ g.device }}</strong
                    ><NTag size="small" :bordered="false" type="warning"
                      >待审批</NTag
                    >
                  </div>
                  <p>{{ actionLabel(g.action) }}</p>
                  <p class="record-meta">
                    申请于 {{ formatTime(g.created) }} ·
                    {{ remainingText(g) }} 后失效
                  </p>
                  <p v-if="!usable(g)" class="warn-text">
                    设备未注册或身份 / 设备已停用
                  </p>
                </div>
                <div class="record-actions">
                  <NButton
                    size="large"
                    type="error"
                    secondary
                    :disabled="stateBusy || logoutBusy"
                    data-testid="grant-deny"
                    @click="planGrant(g, 'deny')"
                    >拒绝</NButton
                  ><NButton
                    size="large"
                    type="primary"
                    :disabled="!usable(g) || stateBusy || logoutBusy"
                    data-testid="grant-allow"
                    @click="planGrant(g, 'allow')"
                    >批准</NButton
                  >
                </div>
              </div>
            </NCard>
            <NCard :bordered="false" class="section-card">
              <template #header
                ><div class="section-title">近期许可与历史</div></template
              >
              <template #header-extra
                ><span class="section-meta"
                  >最近 100 项申请中的记录</span
                ></template
              >
              <NEmpty
                v-if="!history.length"
                description="暂无历史记录"
                class="empty-state"
              />
              <div
                v-for="g in history"
                :key="g.id"
                class="record history-record"
                :data-testid="'grant-' + g.id"
              >
                <div class="record-main">
                  <div class="record-head">
                    <strong
                      >{{ g.agent }} <span class="arrow">→</span>
                      {{ g.device }}</strong
                    ><NTag
                      size="small"
                      :bordered="false"
                      :type="grantStatus(g)[1]"
                      >{{ grantStatus(g)[0] }}</NTag
                    >
                  </div>
                  <p>{{ actionLabel(g.action) }}</p>
                  <p class="record-meta">
                    {{ formatTime(g.created)
                    }}<template v-if="g.state === 'allowed' && live(g)">
                      · 剩余 {{ remainingText(g) }}</template
                    ><template v-if="g.result"> · {{ g.result }}</template>
                  </p>
                </div>
                <div
                  v-if="g.state === 'allowed' && live(g)"
                  class="record-actions"
                >
                  <NButton
                    secondary
                    type="error"
                    size="large"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="grant-revoke"
                    @click="planGrant(g, 'revoke')"
                    >撤销</NButton
                  >
                </div>
              </div>
            </NCard>
            <p class="security-footnote">
              审批仅限制新的认证和一次性动作。撤销不主动中断已建立的 SSH
              会话。此版本只提供固定的状态查询与特权验证。
            </p>
          </template>

          <NCard
            v-else-if="page === 'agents'"
            :bordered="false"
            class="section-card"
          >
            <template #header
              ><div class="section-title">
                Agent 身份
                <NTag :bordered="false" size="small">{{ agents.length }}</NTag>
              </div></template
            >
            <template #header-extra
              ><NButton
                size="large"
                type="primary"
                :disabled="logoutBusy"
                data-testid="agent-add"
                @click="openAgent"
                ><template #icon
                  ><component :is="() => glyph('plus')" /></template
                >登记 Agent</NButton
              ></template
            >
            <NEmpty
              v-if="!agents.length"
              description="还没有登记 Agent"
              class="empty-state"
              ><template #extra
                >添加 Agent 的 OpenSSH Ed25519
                公钥后，即可发起授权申请。</template
              ></NEmpty
            >
            <div
              v-for="a in agents"
              :key="a.id"
              class="record"
              :data-testid="'agent-' + a.id"
            >
              <div class="record-main">
                <div class="record-head">
                  <strong>{{ a.id }}</strong
                  ><NTag
                    :type="a.enabled ? 'success' : 'default'"
                    :bordered="false"
                    size="small"
                    >{{ a.enabled ? "已启用" : "已停用" }}</NTag
                  >
                </div>
                <p class="key-line">ssh-ed25519 {{ a.pub }}</p>
              </div>
              <div class="record-actions">
                <NButton
                  secondary
                  :type="a.enabled ? 'error' : 'primary'"
                  size="large"
                  :disabled="stateBusy || logoutBusy"
                  data-testid="agent-toggle"
                  @click="planToggle('agent', a)"
                  >{{ a.enabled ? "停用" : "启用" }}</NButton
                >
              </div>
            </div>
          </NCard>
          <NCard
            v-else-if="page === 'devices'"
            :bordered="false"
            class="section-card"
          >
            <template #header
              ><div class="section-title">
                已登记设备
                <NTag :bordered="false" size="small">{{ devices.length }}</NTag>
              </div></template
            >
            <template #header-extra
              ><NButton
                size="large"
                type="primary"
                :disabled="logoutBusy"
                data-testid="device-add"
                @click="openDevice()"
                ><template #icon
                  ><component :is="() => glyph('plus')" /></template
                >登记设备</NButton
              ></template
            >
            <NEmpty
              v-if="!devices.length"
              description="还没有登记设备"
              class="empty-state"
              ><template #extra
                >生成一次性注册码，再到目标 Linux 设备完成登记。</template
              ></NEmpty
            >
            <div
              v-for="d in devices"
              :key="d.id"
              class="record"
              :data-testid="'device-' + d.id"
            >
              <div class="record-main">
                <div class="record-head">
                  <strong>{{ d.id }}</strong
                  ><NTag
                    :type="d.enabled ? 'success' : 'default'"
                    :bordered="false"
                    size="small"
                    >{{ d.enabled ? "已启用" : "已停用" }}</NTag
                  ><NTag
                    :type="d.enrolled ? 'info' : 'warning'"
                    :bordered="false"
                    size="small"
                    >{{ d.enrolled ? "已注册" : "等待注册" }}</NTag
                  >
                </div>
                <p class="record-meta">
                  {{
                    d.enrolled
                      ? "独立设备身份已登记。注册不代表批准访问。"
                      : "需要使用一次性注册码在执行端完成注册。"
                  }}
                </p>
              </div>
              <div class="record-actions">
                <NButton
                  v-if="!d.enrolled && d.enabled"
                  secondary
                  size="large"
                  @click="openDevice(d.id)"
                  data-testid="device-regenerate"
                  >重新生成</NButton
                ><NButton
                  secondary
                  :type="d.enabled ? 'error' : 'primary'"
                  size="large"
                  :disabled="stateBusy || logoutBusy"
                  data-testid="device-toggle"
                  @click="planToggle('device', d)"
                  >{{ d.enabled ? "停用" : "启用" }}</NButton
                >
              </div>
            </div>
          </NCard>
          <NCard
            v-else-if="page === 'audit'"
            :bordered="false"
            class="section-card"
          >
            <template #header
              ><div class="section-title">
                近期审计
                <NTag :bordered="false" size="small">{{ audit.length }}</NTag>
              </div></template
            >
            <template #header-extra
              ><span class="section-meta">最近 100 条</span></template
            >
            <NEmpty
              v-if="!audit.length"
              description="暂无审计事件"
              class="empty-state"
            />
            <div
              v-for="e in audit"
              :key="e.seq"
              class="audit-row"
              :data-testid="'audit-' + e.seq"
            >
              <div class="audit-mark">
                <component :is="() => glyph('audit')" />
              </div>
              <div class="audit-description">
                <div>
                  <strong>{{ e.kind }}</strong> <span>{{ e.detail }}</span>
                </div>
                <p>{{ e.subject }}</p>
              </div>
              <time>{{ formatTime(e.at) }}</time>
            </div>
          </NCard>
        </main>
      </div>

      <nav class="mobile-nav" aria-label="主导航">
        <NButton
          v-for="item in navItems"
          :key="item.key"
          quaternary
          :type="page === item.key ? 'primary' : 'default'"
          :class="{ selected: page === item.key }"
          :data-testid="'mobile-nav-' + item.key"
          :aria-current="page === item.key ? 'page' : undefined"
          @click="navigate(item.key)"
          ><span class="mobile-nav-item"
            ><component :is="() => glyph(item.icon)" /><span>{{
              item.short
            }}</span></span
          ></NButton
        >
      </nav>

      <NModal
        v-model:show="actionOpen"
        preset="card"
        :title="plannedAction?.title || '确认操作'"
        class="aag-modal"
        :mask-closable="!actionBusy"
        :close-on-esc="!actionBusy"
        :closable="!actionBusy"
        @after-leave="closeAction"
      >
        <template v-if="plannedAction"
          ><div class="confirm-subject">{{ plannedAction.subject }}</div>
          <p class="muted">{{ plannedAction.operation }}</p>
          <NAlert
            :type="plannedAction.type === 'error' ? 'warning' : 'info'"
            class="feedback"
            >{{ plannedAction.description }}</NAlert
          ><NAlert v-if="actionError" type="error" class="feedback">{{
            actionError
          }}</NAlert>
          <div class="modal-actions">
            <NButton
              size="large"
              data-testid="cancel-action"
              :disabled="actionBusy"
              @click="closeAction"
              >取消</NButton
            ><NButton
              size="large"
              :type="plannedAction.type"
              :loading="actionBusy"
              data-testid="confirm-action"
              @click="confirmAction"
              >确认{{ plannedAction.title }}</NButton
            >
          </div></template
        >
      </NModal>
      <NModal
        v-model:show="agentOpen"
        preset="card"
        title="登记 Agent"
        class="aag-modal"
        :mask-closable="!agentBusy"
        :close-on-esc="!agentBusy"
        :closable="!agentBusy"
      >
        <p class="muted">仅登记公开的 Ed25519 公钥，不上传私钥。</p>
        <NForm @submit.prevent="saveAgent" label-placement="top"
          ><NFormItem label="Agent 名称"
            ><NInput
              v-model:value="agentForm.id"
              placeholder="assistant-one"
              :input-props="{
                'data-testid': 'agent-id',
                'aria-label': 'Agent 名称',
                autocapitalize: 'none',
              }"
              :disabled="agentBusy" /></NFormItem
          ><NFormItem label="OpenSSH 公钥"
            ><NInput
              v-model:value="agentForm.pub"
              type="textarea"
              placeholder="ssh-ed25519 AAAA…"
              :autosize="{ minRows: 3, maxRows: 6 }"
              :input-props="{
                'data-testid': 'agent-public-key',
                'aria-label': 'OpenSSH 公钥',
                spellcheck: false,
              }"
              :disabled="agentBusy"
          /></NFormItem>
          <NAlert v-if="agentError" type="error" class="feedback">{{
            agentError
          }}</NAlert>
          <div class="modal-actions">
            <NButton
              size="large"
              :disabled="agentBusy"
              @click="agentOpen = false"
              >取消</NButton
            ><NButton
              size="large"
              type="primary"
              attr-type="submit"
              :loading="agentBusy"
              data-testid="agent-save"
              >保存身份</NButton
            >
          </div>
        </NForm>
      </NModal>
      <NModal
        v-model:show="deviceOpen"
        preset="card"
        title="生成设备注册码"
        class="aag-modal"
        :mask-closable="!deviceBusy"
        :close-on-esc="!deviceBusy"
        :closable="!deviceBusy"
      >
        <p class="muted">
          每次生成的注册码仅限此设备，10 分钟有效。重新生成会使旧码失效。
        </p>
        <NForm @submit.prevent="saveDevice"
          ><NFormItem label="设备名称"
            ><NInput
              v-model:value="deviceName"
              placeholder="test-device"
              :input-props="{
                'data-testid': 'device-id',
                'aria-label': '设备名称',
                autocapitalize: 'none',
              }"
              :disabled="deviceBusy" /></NFormItem
          ><NAlert v-if="deviceError" type="error" class="feedback">{{
            deviceError
          }}</NAlert>
          <div class="modal-actions">
            <NButton
              size="large"
              :disabled="deviceBusy"
              @click="deviceOpen = false"
              >取消</NButton
            ><NButton
              type="primary"
              attr-type="submit"
              size="large"
              :loading="deviceBusy"
              data-testid="device-save"
              >生成注册码</NButton
            >
          </div></NForm
        >
      </NModal>
      <NModal
        v-model:show="enrollmentOpen"
        preset="card"
        title="设备一次性注册码"
        class="aag-modal"
        :mask-closable="false"
        @after-leave="closeEnrollment"
      >
        <template v-if="enrollment"
          ><p>
            设备：<strong>{{ enrollment.id }}</strong>
          </p>
          <NAlert type="warning" class="feedback"
            >有效期
            {{ Math.floor(enrollment.ttl / 60) }}
            分钟，仅在待登记设备的命令行使用。请勿发布或发送到聊天。关闭窗口后不再显示。</NAlert
          >
          <code class="enrollment-code" data-testid="enrollment-code">{{
            enrollment.token
          }}</code>
          <p v-if="copyError" class="warn-text">{{ copyError }}</p>
          <div class="modal-actions">
            <NButton
              size="large"
              @click="closeEnrollment"
              data-testid="enrollment-close"
              >关闭</NButton
            ><NButton
              type="primary"
              size="large"
              data-testid="enrollment-copy"
              @click="copyEnrollment"
              >{{ copied ? "已复制" : "复制注册码" }}</NButton
            >
          </div>
        </template>
      </NModal>
    </div>
  </NConfigProvider>
</template>
