<script setup>
import NotificationSettings from "./NotificationSettings.vue";
import GatewayShell from "./vendor/soybean-layout/GatewayShell.vue";
import ThemeDrawer from "./vendor/soybean-theme/ThemeDrawer.vue";
import ThemeSchemaSwitch from "./vendor/soybean-theme/ThemeSchemaSwitch.vue";
import { useSoybeanTheme } from "./vendor/soybean-theme/useSoybeanTheme.js";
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

const themeState = useSoybeanTheme();
const { theme, themeOverrides, mode, themeSettingsOpen, toggleMode } =
  themeState;
const mobileDrawerOpen = ref(false);

const icons = {
  shield:
    "M12 2.75 20.5 6v5.75c0 5.1-3.17 8.1-8.5 10-5.33-1.9-8.5-4.9-8.5-10V6L12 2.75Zm-3 9.6 1.85 1.85 4.15-4.4",
  approvals: "M8 4h8l1 2h3v15H4V6h3l1-2Zm0 3h8m-8 8 2 2 5-5",
  agents:
    "M5 18v-2a4 4 0 0 1 4-4h1a4 4 0 0 1 4 4v2M9.5 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM15 12a4 4 0 0 1 4 4v2m-4-14a3.5 3.5 0 0 1 0 6.5",
  devices: "M4 4h16v6H4zM4 14h16v6H4zM7 7h.1M7 17h.1m4-10h6m-6 10h6",
  notifications:
    "M18 8a6 6 0 0 0-12 0c0 7-3 8-3 9h18c0-1-3-2-3-9Zm-8 12a2 2 0 0 0 4 0",
  audit: "M6 3h9l3 3v15H6zM14 3v5h4M9 12h6m-6 4h6",
  refresh: "M20.5 12a8.5 8.5 0 1 1-2.6-6.1L21 9m0-6v6h-6",
  logout: "M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4",
  plus: "M12 5v14M5 12h14",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Zm0 4v5l3 2",
  settings:
    "M10 3h4l.5 2.5 1.8 1.1 2.3-.9 2 3.5-1.8 1.6v2.4l1.8 1.6-2 3.5-2.3-.9-1.8 1.1L14 21h-4l-.5-2.5-1.8-1.1-2.3.9-2-3.5 1.8-1.6v-2.4L3.4 9.2l2-3.5 2.3.9 1.8-1.1L10 3Zm2 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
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
    key: "notifications",
    label: "通知设置",
    short: "通知",
    icon: "notifications",
    description: "选择用于接收待审批提醒的渠道。",
  },
  {
    key: "audit",
    label: "审计日志",
    short: "审计",
    icon: "audit",
    description: "查看最近 100 条授权相关事件。",
  },
];
const menuOptionsFor = (mobile) =>
  navItems.map((i) => ({
    key: i.key,
    label: () =>
      h(
        "span",
        {
          "data-testid": (mobile ? "mobile-nav-" : "nav-") + i.key,
          class: "nav-label",
        },
        [
          i.label,
          i.key === "devices" && pendingPairCount.value
            ? h(
                "span",
                {
                  class: "nav-pair-badge",
                  "aria-label": pendingPairCount.value + " 项设备信任待确认",
                },
                String(pendingPairCount.value),
              )
            : null,
        ],
      ),
    icon: () => glyph(i.icon),
  }));
const menuOptions = menuOptionsFor(false);
const mobileMenuOptions = menuOptionsFor(true);
const page = ref("approvals");
const currentPage = computed(() => navItems.find((i) => i.key === page.value));
function navigate(key) {
  if (navItems.some((i) => i.key === key)) {
    page.value = key;
    mobileDrawerOpen.value = false;
  }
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
const devicePage = ref(1);
const pairPage = ref(1);
const PAGE_SIZE = 100;
const nonnegative = (value, fallback) =>
  Number.isSafeInteger(value) && value >= 0 ? value : fallback;
const positive = (value, fallback) =>
  Number.isSafeInteger(value) && value > 0 ? value : fallback;
function pageCount(value) {
  return Math.max(1, Math.ceil(value / PAGE_SIZE));
}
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
// The ordinary registration flow only prepares instructions; it never creates
// an enrollment token. The device starts the actual request with its own key.
const registerOpen = ref(false);
const pairSettingsOpen = ref(false);
const pairCode = ref("");
const pairCodeError = ref("");
// New code only exists in memory, during the explicit confirmation. It is
// never added to the registration command, dashboard state, or storage.
let pendingJoinCode = "";
function clearPairDraft() {
  pairCode.value = "";
  pendingJoinCode = "";
  pairCodeError.value = "";
}
function openPairSettings() {
  clearPairDraft();
  pairSettingsOpen.value = true;
}
function closePairSettings() {
  pairSettingsOpen.value = false;
  pairCode.value = "";
  pairCodeError.value = "";
}
function editPairSettingsFromRegister() {
  closeRegister();
  openPairSettings();
}
function planPairSettings(enabled) {
  if (enabled) {
    const code = pairCode.value;
    if (
      [...code].length < 16 ||
      [...code].length > 128 ||
      new TextEncoder().encode(code).length > 256
    ) {
      pairCodeError.value =
        "匹配码需为 16–128 个字符，UTF-8 长度不超过 256 字节。";
      return;
    }
    if (code.trim() !== code) {
      pairCodeError.value = "匹配码首尾不要包含空白字符。";
      return;
    }
    pendingJoinCode = code;
    pairCode.value = "";
    pairCodeError.value = "";
    pairSettingsOpen.value = false;
  } else {
    clearPairDraft();
  }
  plannedAction.value = {
    title: enabled
      ? pairing.value.enabled
        ? "更换匹配码"
        : "启用匹配码"
      : "关闭匹配码",
    subject: "设备登记方式",
    operation: "新版设备的可重复使用匹配码",
    description: enabled
      ? "启用或更换后，所有尚未完成登记的设备信任申请都会被撤销。目标设备须重新提交；已登记设备不受影响。新匹配码保存后不会再次显示，请先妥善保存你自己输入的码。"
      : "关闭后，将拒绝新的匹配码登记申请并撤销尚未完成登记的申请。已登记设备不受影响。",
    route: "/admin/pair-settings",
    payload: { enabled },
    type: enabled ? "primary" : "error",
    warning: true,
  };
  if (enabled)
    plannedAction.value = { ...plannedAction.value, joiningCode: true };
  actionError.value = "";
  actionOpen.value = true;
}
const registerName = ref("");
const registerCopied = ref(false);
const registerError = ref("");
const registerCommand = computed(() =>
  /^[a-z][a-z0-9-]{0,47}$/.test(registerName.value)
    ? "sudo /usr/local/libexec/aag register --origin " +
      shellQuote(window.location.origin) +
      " --device " +
      registerName.value
    : "",
);
function shellQuote(value) {
  // Quote even browser-normalized origins (e.g. IPv6 addresses) for a Linux shell.
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}
function openRegister() {
  registerName.value = "";
  registerCopied.value = false;
  registerError.value = "";
  registerOpen.value = true;
}
function closeRegister() {
  registerOpen.value = false;
  registerName.value = "";
  registerCopied.value = false;
  registerError.value = "";
}
function resetRegisterCopy() {
  registerCopied.value = false;
  registerError.value = "";
}
async function copyRegister() {
  if (!registerCommand.value || !pairing.value.enabled) return;
  const command = registerCommand.value;
  try {
    await navigator.clipboard.writeText(command);
    if (registerCommand.value === command && registerOpen.value)
      registerCopied.value = true;
  } catch {
    registerError.value = "无法访问剪贴板，请选中命令手动复制。";
  }
}
const enrollment = shallowRef(null);
const enrollmentOpen = ref(false);
const copied = ref(false);
const copyError = ref("");

function clearSession() {
  epoch++;
  refreshSeq++;
  csrf = "";
  dashboard.value = null;
  devicePage.value = 1;
  pairPage.value = 1;
  stateBusy.value = false;
  stateError.value = "";
  refreshedAt.value = null;
  notice.value = "";
  password.value = "";
  page.value = "approvals";
  mobileDrawerOpen.value = false;
  themeSettingsOpen.value = false;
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
  closeRegister();
  closePairSettings();
  clearPairDraft();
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
      e.message =
        path === "/admin/device-remove"
          ? "只能移除已停用且没有有效操作许可的设备。请先撤销相关许可，刷新后再试。"
          : "状态已变化或对象已存在，请刷新后确认。";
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
    const j = await api(
      "/admin/state?devicePage=" +
        devicePage.value +
        "&pairPage=" +
        pairPage.value,
    );
    if (rev !== epoch || seq !== refreshSeq || logoutBusy.value) return;
    if (
      !Array.isArray(j.agents) ||
      !Array.isArray(j.devices) ||
      typeof j.pairing?.enabled !== "boolean" ||
      (j.pairing.updated !== null && !Number.isFinite(j.pairing.updated)) ||
      !Array.isArray(j.pairs) ||
      j.pairs.some(
        (p) => typeof p?.id !== "string" || !/^[a-f0-9]{64}$/.test(p.id),
      ) ||
      !Array.isArray(j.requests) ||
      !Array.isArray(j.audit) ||
      !Number.isFinite(j.now)
    )
      throw new Error("服务返回了无效的授权列表。");
    const lastDevicePage = pageCount(
      nonnegative(j.counts?.devices, j.devices.length),
    );
    const lastPairPage = pageCount(
      nonnegative(j.counts?.pairs, j.pairs.length),
    );
    if (devicePage.value > lastDevicePage || pairPage.value > lastPairPage) {
      devicePage.value = Math.min(devicePage.value, lastDevicePage);
      pairPage.value = Math.min(pairPage.value, lastPairPage);
      stateBusy.value = false;
      await refresh();
      return;
    }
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
async function changeListPage(kind, next) {
  const current = kind === "device" ? devicePage : pairPage;
  const max = kind === "device" ? devicePageCount.value : pairPageCount.value;
  if (stateBusy.value || next < 1 || next > max || current.value === next)
    return;
  current.value = next;
  await refreshAfterMutation();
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
const pairs = computed(() => dashboard.value?.pairs ?? []);
const pairing = computed(
  () => dashboard.value?.pairing ?? { enabled: false, updated: null },
);
const registeredDevices = computed(() =>
  devices.value.filter((d) => d.enrolled),
);
const legacyIncompleteDevices = computed(() =>
  devices.value.filter((d) => !d.enrolled),
);
const pendingPairs = computed(() =>
  pairs.value.filter((p) => p.state === "pending" && live(p)),
);
const approvedPairs = computed(() =>
  pairs.value.filter((p) => p.state === "approved" && live(p)),
);
const deviceCount = computed(() =>
  nonnegative(dashboard.value?.counts?.devices, devices.value.length),
);
const pendingPairCount = computed(() =>
  nonnegative(dashboard.value?.counts?.pendingPairs, pendingPairs.value.length),
);
const totalPairCount = computed(() =>
  nonnegative(dashboard.value?.counts?.pairs, pairs.value.length),
);
const pendingDeviceLimit = computed(() =>
  positive(dashboard.value?.limits?.pendingDevices, 100),
);
const devicePageCount = computed(() => pageCount(deviceCount.value));
const pairPageCount = computed(() => pageCount(totalPairCount.value));
const pairHistory = computed(() =>
  pairs.value.filter(
    (p) => !["pending", "approved"].includes(p.state) || !live(p),
  ),
);
function pairFingerprint(pair) {
  return "SHA256:" + pair.id;
}
function pairStatus(pair) {
  if (["pending", "approved"].includes(pair.state) && !live(pair))
    return ["已过期", "default"];
  return (
    {
      pending: ["待信任确认", "warning"],
      approved: ["已信任 · 等待设备登记", "info"],
      registered: ["已完成登记", "success"],
      denied: ["已拒绝", "error"],
      revoked: ["已撤销", "default"],
      expired: ["已过期", "default"],
      conflict: ["设备名称冲突", "error"],
    }[pair.state] || ["未知状态", "default"]
  );
}
const requests = computed(() => dashboard.value?.requests ?? []);
const audit = computed(() => dashboard.value?.audit ?? []);
const live = (g) => g.until > serverClock.value;
const usable = (g) =>
  Boolean(
    (g.agent_enabled ?? agents.value.find((a) => a.id === g.agent)?.enabled) &&
      (g.device_enabled ??
        devices.value.find((d) => d.id === g.device)?.enabled) &&
      (g.device_enrolled ??
        devices.value.find((d) => d.id === g.device)?.enrolled),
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
    label: "设备总数",
    value: dashboard.value ? deviceCount.value : "—",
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
function planPair(pair, decision) {
  const labels = { allow: "信任设备", deny: "拒绝设备", revoke: "撤销信任" };
  plannedAction.value = {
    title: labels[decision],
    subject: pair.device,
    operation: "设备登记（不授予 SSH 或特权操作许可）",
    fingerprint: pairFingerprint(pair),
    description:
      decision === "allow"
        ? "请逐字核对这条 SHA256 指纹与目标设备上 aag register 显示的指纹。只有确实由你在目标设备发起，且完整指纹一致时，才确认信任。设备还需自行完成登记；以后 Agent 操作仍须另外审批。"
        : decision === "deny"
          ? "拒绝后，本次登记申请不能建立设备身份。"
          : "撤销后，尚未完成的登记许可不再有效。若设备已完成登记，请到已登记设备列表中停用该设备。",
    route: "/admin/pair-decision",
    payload: { id: pair.id, decision },
    type: decision === "allow" ? "primary" : "error",
  };
  actionError.value = "";
  actionOpen.value = true;
}
function planDeviceRemove(device) {
  if (device.enabled) return;
  plannedAction.value = {
    title: "永久移除设备",
    subject: device.id,
    operation: "仅限已停用且没有有效操作许可的设备",
    description:
      "永久从授权中心移除该设备身份及其历史操作许可。审计记录仍会保留。此操作无法撤回，设备以后若需使用，必须重新登记。不会修改目标设备上的配置或文件。",
    route: "/admin/device-remove",
    payload: { id: device.id },
    type: "error",
    warning: true,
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
  if (plannedAction.value?.route === "/admin/pair-settings") clearPairDraft();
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
  let payload = item.payload;
  if (item.joiningCode) {
    if (!pendingJoinCode) {
      actionBusy.value = false;
      closeAction();
      openPairSettings();
      pairCodeError.value = "请重新输入匹配码。";
      return;
    }
    payload = { enabled: true, code: pendingJoinCode };
    clearPairDraft();
  }
  try {
    try {
      await api(item.route, payload);
    } finally {
      if (item.joiningCode) delete payload.code;
    }
    if (rev !== epoch) return;
    actionOpen.value = false;
    plannedAction.value = null;
    notice.value = "已" + item.title.replace(/^重新/, "") + "。";
    await refreshAfterMutation();
  } catch (e) {
    if (!e.expired && rev === epoch) {
      if (item.joiningCode) {
        // Do not retain or retry the code silently after an uncertain response.
        actionOpen.value = false;
        plannedAction.value = null;
        openPairSettings();
        pairCodeError.value =
          "未确认新匹配码已保存；请重新检查设置，再决定是否重试。 " +
          asMessage(e);
        await refreshAfterMutation();
      } else actionError.value = asMessage(e);
    }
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
    :theme="theme"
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
      <GatewayShell v-model:drawer-open="mobileDrawerOpen">
        <template #sider="{ collapsed, mobile }">
          <div
            :class="['sidebar', { 'sidebar-collapsed': collapsed && !mobile }]"
          >
            <div class="sidebar-brand">
              <div class="brand-mark small">
                <component :is="() => glyph('shield')" />
              </div>
              <div v-if="!collapsed || mobile">
                <strong>Agent Access</strong><small>授权中心</small>
              </div>
            </div>
            <div v-if="!collapsed || mobile" class="sidebar-label">工作台</div>
            <NMenu
              :options="mobile ? mobileMenuOptions : menuOptions"
              :value="page"
              :indent="16"
              :collapsed="collapsed && !mobile"
              :collapsed-width="64"
              :collapsed-icon-size="22"
              @update:value="navigate"
            />
            <div v-if="!collapsed || mobile" class="sidebar-footer">
              <span class="indicator"></span><span>管理员会话</span>
            </div>
          </div>
        </template>

        <template #header>
          <div class="topbar">
            <div class="breadcrumb">
              <strong>授权中心</strong><span>/</span>{{ currentPage.label }}
            </div>
            <div class="header-actions">
              <ThemeSchemaSwitch :theme-schema="mode" @switch="toggleMode" />
              <NButton
                quaternary
                size="small"
                data-testid="theme-settings"
                aria-label="主题与界面设置"
                @click="themeSettingsOpen = true"
                ><template #icon
                  ><component :is="() => glyph('settings')" /></template
              ></NButton>
              <NDivider vertical class="header-divider" />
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
              <NDivider vertical class="header-divider" />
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
          </div>
        </template>

        <div class="content">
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
          <template v-else-if="page === 'devices'">
            <NCard :bordered="false" class="section-card">
              <template #header>
                <div class="section-title">
                  设备信任申请
                  <NTag
                    :bordered="false"
                    size="small"
                    type="warning"
                    data-testid="device-pending-badge"
                    >{{ pendingPairCount }} 项待确认</NTag
                  >
                </div>
              </template>
              <template #header-extra>
                <NButton
                  size="large"
                  type="primary"
                  :disabled="logoutBusy"
                  data-testid="device-add"
                  @click="openRegister"
                >
                  <template #icon
                    ><component :is="() => glyph('plus')" /></template
                  >登记设备
                </NButton>
              </template>
              <div class="pair-gate-card">
                <div class="pair-gate-info">
                  <div class="record-head">
                    <strong>设备匹配码</strong
                    ><NTag
                      :type="pairing.enabled ? 'success' : 'default'"
                      size="small"
                      :bordered="false"
                      data-testid="pairing-status"
                      >{{ pairing.enabled ? "已启用" : "未启用" }}</NTag
                    >
                  </div>
                  <p class="record-meta">
                    {{
                      pairing.enabled
                        ? "多个新设备可使用同一个匹配码提交信任申请。匹配码不是设备访问许可。"
                        : "需要先设置匹配码，新的设备才能提交信任申请。"
                    }}
                  </p>
                  <p class="record-meta" data-testid="pending-device-capacity">
                    待信任确认：{{ pendingPairCount }} /
                    {{ pendingDeviceLimit }}
                  </p>
                  <p class="record-meta">
                    达到上限时，新的有效登记申请会替换最早的未批准申请；已经批准或已登记的设备不受影响。
                  </p>
                  <p v-if="pairing.updated" class="record-meta">
                    最近更新 {{ formatTime(pairing.updated) }}
                  </p>
                </div>
                <div class="pair-gate-actions">
                  <NButton
                    size="large"
                    :type="pairing.enabled ? 'default' : 'primary'"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="pair-settings"
                    @click="openPairSettings"
                    >{{
                      pairing.enabled ? "更换匹配码" : "设置匹配码"
                    }}</NButton
                  >
                  <NButton
                    v-if="pairing.enabled"
                    secondary
                    type="error"
                    size="large"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="pair-disable"
                    @click="planPairSettings(false)"
                    >关闭</NButton
                  >
                </div>
              </div>
              <NAlert type="info" class="feedback">
                匹配码只允许设备发起登记。仍需在这里逐字核对完整指纹、信任设备。登记仅建立设备身份，不允许
                Agent 直接登录或执行操作。
              </NAlert>
              <NEmpty
                v-if="!pendingPairs.length && !approvedPairs.length"
                :description="
                  pairPageCount > 1
                    ? '本页暂无待处理设备申请'
                    : '暂无设备信任申请'
                "
                class="empty-state"
              >
                <template #extra
                  >点击“登记设备”查看命令；在目标设备发起后，本页会自动更新。</template
                >
              </NEmpty>
              <div
                v-for="pair in pendingPairs"
                :key="pair.id"
                class="record pairing-record"
                :data-testid="'device-pair-' + pair.id"
              >
                <div class="record-main">
                  <div class="record-head">
                    <strong>{{ pair.device }}</strong
                    ><NTag size="small" type="warning" :bordered="false">{{
                      pairStatus(pair)[0]
                    }}</NTag>
                  </div>
                  <p class="record-meta">
                    设备自报（未经验证）：{{ pair.os || "未知系统" }} /
                    {{ pair.arch || "未知架构" }}
                  </p>
                  <div class="fingerprint-label">
                    与目标设备终端显示的指纹逐字核对
                  </div>
                  <code
                    class="pair-fingerprint"
                    data-testid="pair-fingerprint"
                    >{{ pairFingerprint(pair) }}</code
                  >
                  <p class="record-meta">
                    申请于 {{ formatTime(pair.created) }} ·
                    {{ remainingText(pair) }} 后失效
                  </p>
                </div>
                <div class="record-actions">
                  <NButton
                    size="large"
                    type="error"
                    secondary
                    :disabled="stateBusy || logoutBusy"
                    data-testid="pair-deny"
                    @click="planPair(pair, 'deny')"
                    >拒绝</NButton
                  >
                  <NButton
                    size="large"
                    type="primary"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="pair-allow"
                    @click="planPair(pair, 'allow')"
                    >信任</NButton
                  >
                </div>
              </div>
              <div v-if="approvedPairs.length" class="pair-subheading">
                已信任 · 等待设备登记
              </div>
              <div
                v-for="pair in approvedPairs"
                :key="pair.id"
                class="record pairing-record"
                :data-testid="'device-pair-' + pair.id"
              >
                <div class="record-main">
                  <div class="record-head">
                    <strong>{{ pair.device }}</strong
                    ><NTag size="small" type="info" :bordered="false">{{
                      pairStatus(pair)[0]
                    }}</NTag>
                  </div>
                  <code
                    class="pair-fingerprint"
                    data-testid="pair-fingerprint"
                    >{{ pairFingerprint(pair) }}</code
                  >
                  <p class="record-meta">
                    目标设备尚未领取登记许可 · {{ remainingText(pair) }} 后失效
                  </p>
                </div>
                <div class="record-actions">
                  <NButton
                    size="large"
                    secondary
                    type="error"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="pair-revoke"
                    @click="planPair(pair, 'revoke')"
                    >撤销信任</NButton
                  >
                </div>
              </div>
              <div
                v-if="pairPageCount > 1"
                class="list-pagination"
                data-testid="pair-pagination"
              >
                <span>登记记录第 {{ pairPage }} / {{ pairPageCount }} 页</span>
                <div>
                  <NButton
                    size="small"
                    :disabled="pairPage <= 1 || stateBusy"
                    data-testid="pair-prev"
                    @click="changeListPage('pair', pairPage - 1)"
                    >上一页</NButton
                  ><NButton
                    size="small"
                    :disabled="pairPage >= pairPageCount || stateBusy"
                    data-testid="pair-next"
                    @click="changeListPage('pair', pairPage + 1)"
                    >下一页</NButton
                  >
                </div>
              </div>
            </NCard>
            <NCard :bordered="false" class="section-card">
              <template #header
                ><div class="section-title">
                  已登记设备
                  <NTag :bordered="false" size="small">{{
                    devicePageCount > 1
                      ? "本页 " + registeredDevices.length
                      : registeredDevices.length
                  }}</NTag>
                </div></template
              >
              <p class="device-cap-note" data-testid="device-capacity">
                设备总数：{{ deviceCount }}（包含旧版待注册记录）·
                已登记设备不受待确认队列上限影响。
              </p>
              <NEmpty
                v-if="!registeredDevices.length"
                :description="
                  devicePageCount > 1
                    ? '本页暂无已登记设备'
                    : '还没有完成登记的设备'
                "
                class="empty-state"
                ><template #extra
                  >设备通过信任确认并领取登记许可后，会出现在这里。</template
                ></NEmpty
              >
              <div
                v-for="d in registeredDevices"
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
                    ><NTag type="info" :bordered="false" size="small"
                      >已登记</NTag
                    >
                  </div>
                  <p class="record-meta">
                    独立设备身份已登记。登记不代表批准访问。
                  </p>
                </div>
                <div class="record-actions">
                  <NButton
                    secondary
                    :type="d.enabled ? 'error' : 'primary'"
                    size="large"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="device-toggle"
                    @click="planToggle('device', d)"
                    >{{ d.enabled ? "停用" : "启用" }}</NButton
                  >
                  <NButton
                    v-if="!d.enabled"
                    secondary
                    type="error"
                    size="large"
                    :disabled="stateBusy || logoutBusy"
                    data-testid="device-remove"
                    @click="planDeviceRemove(d)"
                    >移除</NButton
                  >
                </div>
              </div>
              <div
                v-if="devicePageCount > 1"
                class="list-pagination"
                data-testid="device-pagination"
              >
                <span>设备第 {{ devicePage }} / {{ devicePageCount }} 页</span>
                <div>
                  <NButton
                    size="small"
                    :disabled="devicePage <= 1 || stateBusy"
                    data-testid="device-prev"
                    @click="changeListPage('device', devicePage - 1)"
                    >上一页</NButton
                  ><NButton
                    size="small"
                    :disabled="devicePage >= devicePageCount || stateBusy"
                    data-testid="device-next"
                    @click="changeListPage('device', devicePage + 1)"
                    >下一页</NButton
                  >
                </div>
              </div>
            </NCard>
            <NCard
              v-if="pairHistory.length"
              :bordered="false"
              class="section-card"
            >
              <template #header
                ><div class="section-title">
                  近期设备信任记录
                  <NTag :bordered="false" size="small">{{
                    pairHistory.length
                  }}</NTag>
                </div></template
              >
              <details class="pair-details" data-testid="device-pair-history">
                <summary>展开历史登记申请</summary>
                <div
                  v-for="pair in pairHistory"
                  :key="pair.id"
                  class="record pairing-record"
                  :data-testid="'device-pair-' + pair.id"
                >
                  <div class="record-main">
                    <div class="record-head">
                      <strong>{{ pair.device }}</strong
                      ><NTag
                        size="small"
                        :type="pairStatus(pair)[1]"
                        :bordered="false"
                        >{{ pairStatus(pair)[0] }}</NTag
                      >
                    </div>
                    <code class="pair-fingerprint">{{
                      pairFingerprint(pair)
                    }}</code>
                    <p class="record-meta">
                      申请于 {{ formatTime(pair.created) }}
                    </p>
                  </div>
                </div>
              </details>
            </NCard>
            <NCard :bordered="false" class="section-card legacy-card">
              <details class="pair-details" data-testid="device-legacy">
                <summary>兼容旧设备：一次性注册码（非默认方式）</summary>
                <p class="muted">
                  只有旧版本客户端尚不支持 aag register 时才需要使用此方式。
                </p>
                <NButton
                  secondary
                  size="large"
                  :disabled="logoutBusy"
                  data-testid="device-legacy-add"
                  @click="openDevice()"
                  >生成旧版注册码</NButton
                >
                <div
                  v-for="d in legacyIncompleteDevices"
                  :key="d.id"
                  class="record"
                  :data-testid="'device-' + d.id"
                >
                  <div class="record-main">
                    <div class="record-head">
                      <strong>{{ d.id }}</strong
                      ><NTag
                        :type="d.enabled ? 'warning' : 'default'"
                        size="small"
                        :bordered="false"
                        >{{ d.enabled ? "等待旧版注册" : "已停用" }}</NTag
                      >
                    </div>
                    <p class="record-meta">旧版登记尚未完成。</p>
                  </div>
                  <div class="record-actions">
                    <NButton
                      v-if="d.enabled"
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
                    <NButton
                      v-if="!d.enabled"
                      secondary
                      type="error"
                      size="large"
                      :disabled="stateBusy || logoutBusy"
                      data-testid="device-remove"
                      @click="planDeviceRemove(d)"
                      >移除</NButton
                    >
                  </div>
                </div>
              </details>
            </NCard>
          </template>
          <NotificationSettings
            v-else-if="page === 'notifications'"
            :api="api"
            :locked="logoutBusy"
          />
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
        </div>
      </GatewayShell>
      <ThemeDrawer :controller="themeState" />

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
          <code
            v-if="plannedAction.fingerprint"
            class="pair-fingerprint confirm-fingerprint"
            data-testid="pair-confirm-fingerprint"
            >{{ plannedAction.fingerprint }}</code
          >
          <NAlert
            :type="
              plannedAction.warning || plannedAction.type === 'error'
                ? 'warning'
                : 'info'
            "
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
        :show="pairSettingsOpen"
        preset="card"
        :title="pairing.enabled ? '更换设备匹配码' : '设置设备匹配码'"
        class="aag-modal"
        @update:show="
          (value) => {
            if (!value) closePairSettings();
          }
        "
      >
        <p class="muted">
          匹配码由你设置，可用于多台新设备的登记，直到你更换或关闭。它只允许提交设备信任申请，不直接授予访问权限。保存后不会再次显示，请先自行妥善保存。
        </p>
        <NForm @submit.prevent="planPairSettings(true)">
          <NFormItem label="新匹配码">
            <NInput
              v-model:value="pairCode"
              type="password"
              show-password-on="click"
              placeholder="至少 16 个字符的长口令"
              :input-props="{
                'data-testid': 'pair-code',
                'aria-label': '新匹配码',
                autocomplete: 'off',
                spellcheck: false,
              }"
            />
          </NFormItem>
          <NAlert
            v-if="pairCodeError"
            type="error"
            role="alert"
            class="feedback"
            >{{ pairCodeError }}</NAlert
          >
          <NAlert v-if="pairing.enabled" type="warning" class="feedback"
            >更换码会撤销尚未完成登记的所有设备申请；已登记设备不受影响。</NAlert
          >
          <div class="modal-actions">
            <NButton size="large" @click="closePairSettings">取消</NButton>
            <NButton
              size="large"
              type="primary"
              attr-type="submit"
              :disabled="!pairCode"
              data-testid="pair-save"
              >继续确认</NButton
            >
          </div>
        </NForm>
      </NModal>
      <NModal
        v-model:show="registerOpen"
        preset="card"
        title="登记设备"
        class="aag-modal"
        @after-leave="closeRegister"
      >
        <ol class="registration-steps">
          <li>
            在目标 Linux 设备完成 AAG 安装，确保 /usr/local/libexec/aag
            已安装，填写该设备名称。
          </li>
          <li>
            在该设备终端由本机管理员执行下方命令，按提示私密输入匹配码（不会显示），保留终端并核对它显示的
            SHA256 指纹。
          </li>
          <li>
            返回本页，等待出现设备信任申请。核对完整指纹一致后信任，设备会自行完成登记。若等待超时，在同一设备重新运行原命令继续。
          </li>
        </ol>
        <NAlert v-if="!pairing.enabled" type="warning" class="feedback">
          <p>当前匹配码未启用，请先设置匹配码才能发起登记。</p>
          <NButton
            secondary
            type="warning"
            size="small"
            class="pair-config-link"
            @click="editPairSettingsFromRegister"
            >去设置匹配码</NButton
          >
        </NAlert>
        <p v-if="pairing.enabled" class="registration-hint">
          请使用已配置的匹配码。不要把匹配码拼进命令或发到聊天。
        </p>
        <NForm @submit.prevent="copyRegister">
          <NFormItem label="设备名称">
            <NInput
              v-model:value="registerName"
              placeholder="my-device"
              :input-props="{
                'data-testid': 'device-command-name',
                'aria-label': '设备名称',
                autocapitalize: 'none',
                spellcheck: false,
              }"
              maxlength="48"
              @update:value="resetRegisterCopy"
            />
          </NFormItem>
          <p v-if="registerName && !registerCommand" class="warn-text">
            名称为 1–48 个小写字母、数字或连字符，必须以字母开头。
          </p>
          <div v-if="registerCommand" class="register-command">
            <code data-testid="device-register-command">{{
              registerCommand
            }}</code>
          </div>
          <p v-else class="record-meta">输入有效的设备名称后生成命令。</p>
          <p v-if="registerError" class="warn-text">{{ registerError }}</p>
          <div class="modal-actions">
            <NButton
              size="large"
              data-testid="device-command-close"
              @click="closeRegister"
              >返回设备列表</NButton
            >
            <NButton
              size="large"
              type="primary"
              attr-type="submit"
              :disabled="!registerCommand || !pairing.enabled"
              data-testid="device-copy-command"
              >{{ registerCopied ? "已复制" : "复制登记命令" }}</NButton
            >
          </div>
        </NForm>
      </NModal>
      <NModal
        v-model:show="deviceOpen"
        preset="card"
        title="兼容旧设备 · 生成一次性注册码"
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
