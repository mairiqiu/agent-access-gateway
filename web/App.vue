<script setup>
import NotificationSettings from "./NotificationSettings.vue";
import ResourceLists from "./ResourceLists.vue";
import DeviceManagement from "./DeviceManagement.vue";
import GatewayShell from "./vendor/soybean-layout/GatewayShell.vue";
import ButtonIcon from "./vendor/soybean-chrome/ButtonIcon.vue";
import UserAvatar from "./vendor/soybean-chrome/UserAvatar.vue";
import GlobalHeader from "./vendor/soybean-chrome/GlobalHeader.vue";
import GlobalSider from "./vendor/soybean-chrome/GlobalSider.vue";
import LoginPage from "./vendor/soybean-login/LoginPage.vue";
import ThemeDrawer from "./vendor/soybean-theme/ThemeDrawer.vue";
import ThemeSchemaSwitch from "./vendor/soybean-theme/ThemeSchemaSwitch.vue";
import { useSoybeanTheme } from "./vendor/soybean-theme/useSoybeanTheme.js";
import {
  computed,
  h,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
  nextTick,
} from "vue";
import { parseFocusHash } from "../shared/approval-links.mjs";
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
const deviceTab = ref("pending");
const focusTarget = shallowRef(null);
const focusRecord = shallowRef(null);
let lastScrolledFocus = "";
function clearFocus() {
  focusTarget.value = null;
  focusRecord.value = null;
  lastScrolledFocus = "";
  if (parseFocusHash(window.location.hash))
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
}
function useFocusHash() {
  const target = parseFocusHash(window.location.hash);
  focusTarget.value = target;
  focusRecord.value = null;
  lastScrolledFocus = "";
  if (!target) return;
  page.value = target.kind === "pair" ? "devices" : "approvals";
  if (target.kind === "pair") {
    deviceTab.value = "pending";
    pairPage.value = 1;
  }
}
function onFocusHashChange() {
  if (authState.value !== "authenticated") return;
  useFocusHash();
  refreshAfterMutation();
}
function changeDeviceTab(tab) {
  if (!["pending", "trusted"].includes(tab) || tab === deviceTab.value) return;
  clearFocus();
  deviceTab.value = tab;
  pairPage.value = 1;
  refreshAfterMutation();
}
function focused(kind, id) {
  return (
    focusTarget.value?.kind === kind &&
    focusTarget.value?.id === id &&
    !!focusRecord.value &&
    live(focusRecord.value)
  );
}
function includeFocus(rows, kind) {
  const r = focusRecord.value;
  return focusTarget.value?.kind === kind && r && live(r)
    ? [r, ...rows.filter((x) => x.id !== r.id)]
    : rows;
}
const currentPage = computed(() => navItems.find((i) => i.key === page.value));
function navigate(key) {
  if (navItems.some((i) => i.key === key)) {
    clearFocus();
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

const pairSettingsOpen = ref(false);
const pairCode = ref("");
const pairCodeError = ref("");
const pairCodeFeedback = ref("");
// New code only exists in memory, during the explicit confirmation. It is
// never added to the registration command, dashboard state, or storage.
// Only an explicit copy may transfer the unsaved value to the clipboard.
let pendingJoinCode = "";
function clearPairDraft() {
  pairCode.value = "";
  pendingJoinCode = "";
  pairCodeError.value = "";
  pairCodeFeedback.value = "";
}
function openPairSettings() {
  clearPairDraft();
  pairSettingsOpen.value = true;
}
function closePairSettings() {
  pairSettingsOpen.value = false;
  pairCode.value = "";
  pairCodeError.value = "";
  pairCodeFeedback.value = "";
}
function onPairCodeEdited() {
  pairCodeError.value = "";
  pairCodeFeedback.value = "";
}
function generatePairCode() {
  // 18 uniform CSPRNG bytes encode to exactly 24 URL-safe characters (144 bits).
  // No network call, fallback to Math.random, or automatic saving.
  try {
    const random = globalThis.crypto.getRandomValues(new Uint8Array(18));
    pairCode.value = btoa(String.fromCharCode(...random))
      .replaceAll("+", "-")
      .replaceAll("/", "_");
    pairCodeError.value = "";
    pairCodeFeedback.value = "已生成 24 位随机匹配码，请复制保存后再继续确认。";
  } catch {
    pairCodeFeedback.value = "";
    pairCodeError.value = "当前浏览器无法安全生成匹配码，请手动输入。";
  }
}
async function copyPairCode() {
  const value = pairCode.value;
  if (!pairSettingsOpen.value || !value) return;
  try {
    await navigator.clipboard.writeText(value);
    if (pairSettingsOpen.value && pairCode.value === value)
      pairCodeFeedback.value = "已复制匹配码。它仍未保存，请继续确认。";
  } catch {
    if (pairSettingsOpen.value && pairCode.value === value)
      pairCodeFeedback.value =
        "无法访问剪贴板，请通过输入框的眼睛图标查看并手动复制。";
  }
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
    pairCodeFeedback.value = "";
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
      ? "启用或更换后，所有尚未完成登记的设备信任申请都会被撤销。目标设备须重新提交；已登记设备不受影响。新匹配码保存后不会再次显示，请先妥善保存。"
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
  deviceTab.value = "pending";
  focusTarget.value = null;
  focusRecord.value = null;
  lastScrolledFocus = "";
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

  closePairSettings();
  clearPairDraft();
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
  useFocusHash();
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
    clearFocus();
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
    const target = focusTarget.value;
    const j = await api(
      "/admin/state?devices=enrolled&pairView=" +
        deviceTab.value +
        "&devicePage=" +
        devicePage.value +
        "&pairPage=" +
        pairPage.value,
    );
    if (rev !== epoch || seq !== refreshSeq || logoutBusy.value) return;
    if (target && focusTarget.value === target) {
      const focus = await api(
        "/admin/focus?kind=" + target.kind + "&id=" + target.id,
      );
      if (rev !== epoch || seq !== refreshSeq || logoutBusy.value) return;
      if (focusTarget.value === target)
        focusRecord.value =
          focus.record?.id === target.id && focus.record?.state === "pending"
            ? focus.record
            : null;
    }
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
      nonnegative(j.counts?.visiblePairs, j.pairs.length),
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
    if (
      target &&
      focusTarget.value === target &&
      focusRecord.value &&
      lastScrolledFocus !== target.id
    ) {
      await nextTick();
      if (focusTarget.value === target && rev === epoch && seq === refreshSeq) {
        const record = document.querySelector(
          '[data-testid="' +
            (target.kind === "pair" ? "device-pair-" : "grant-") +
            target.id +
            '"]',
        );
        if (record) {
          record.scrollIntoView({ block: "center", behavior: "auto" });
          lastScrolledFocus = target.id;
        }
      }
    }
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
  window.addEventListener("hashchange", onFocusHashChange);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  clearInterval(clockTimer);
  window.removeEventListener("pageshow", onPageShow);
  window.removeEventListener("hashchange", onFocusHashChange);
  clearSession();
});

const agents = computed(() => dashboard.value?.agents ?? []);
const devices = computed(() => dashboard.value?.devices ?? []);
const pairs = computed(() =>
  includeFocus(dashboard.value?.pairs ?? [], "pair"),
);
const pairing = computed(
  () => dashboard.value?.pairing ?? { enabled: false, updated: null },
);
const registeredDevices = computed(() =>
  devices.value.filter((d) => d.enrolled),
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
  nonnegative(dashboard.value?.counts?.visiblePairs, pairs.value.length),
);
const pendingDeviceLimit = computed(() =>
  positive(dashboard.value?.limits?.pendingDevices, 100),
);
const devicePageCount = computed(() => pageCount(deviceCount.value));
const pairPageCount = computed(() => pageCount(totalPairCount.value));
const pairHistory = computed(() => dashboard.value?.historicalPairs ?? []);
const trustedPairCount = computed(() =>
  nonnegative(
    dashboard.value?.counts?.trustedPairs,
    approvedPairs.value.length,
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
const requests = computed(() =>
  includeFocus(dashboard.value?.requests ?? [], "grant"),
);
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
</script>

<template>
  <NConfigProvider
    :theme="theme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <LoginPage
      v-if="authState !== 'authenticated'"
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
        ><img
          class="aag-brand-logo"
          data-testid="brand-logo"
          :src="adminBase + '/logo.svg'"
          alt=""
      /></template>
    </LoginPage>

    <div v-else class="app-shell" data-testid="dashboard">
      <GatewayShell v-model:drawer-open="mobileDrawerOpen">
        <template #sider="{ collapsed, mobile }">
          <GlobalSider
            :collapsed="collapsed && !mobile"
            :value="page"
            :options="mobile ? mobileMenuOptions : menuOptions"
            @navigate="navigate"
          >
            <template #logo
              ><img
                class="aag-brand-logo"
                data-testid="brand-logo"
                :src="adminBase + '/logo.svg'"
                alt=""
            /></template>
          </GlobalSider>
        </template>

        <template #header="{ mobile }">
          <GlobalHeader :mobile="mobile" :page-label="currentPage.label">
            <template #page-icon
              ><component :is="() => glyph(currentPage.icon)"
            /></template>
            <ButtonIcon
              :tooltip-content="
                stateError
                  ? '刷新（状态可能已变化）'
                  : refreshedAt
                    ? '刷新 · 上次同步 ' +
                      refreshedAt.toLocaleTimeString('zh-CN', { hour12: false })
                    : '刷新'
              "
              :loading="stateBusy"
              @click="refresh"
              data-testid="refresh"
              aria-label="刷新"
              ><component :is="() => glyph('refresh')"
            /></ButtonIcon>
            <ThemeSchemaSwitch :theme-schema="mode" @switch="toggleMode" />
            <ButtonIcon
              tooltip-content="主题与界面设置"
              data-testid="theme-settings"
              aria-label="主题与界面设置"
              @click="themeSettingsOpen = true"
              ><component :is="() => glyph('settings')"
            /></ButtonIcon>
            <UserAvatar :busy="logoutBusy" @logout="logout" />
          </GlobalHeader>
        </template>

        <div class="soy-global-content">
          <h1 class="soy-page-title">{{ currentPage.label }}</h1>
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
          <NAlert
            v-if="focusTarget && dashboard"
            :type="focusRecord && live(focusRecord) ? 'info' : 'warning'"
            class="feedback"
            data-testid="approval-link-notice"
            closable
            @close="clearFocus"
          >
            {{
              focusRecord && live(focusRecord)
                ? "已定位通知对应的待审批申请，请核对后手动选择。"
                : "该通知对应的申请已处理、过期或不存在。"
            }}
          </NAlert>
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

          <ResourceLists
            v-else-if="['approvals', 'agents', 'audit'].includes(page)"
            :key="page"
            :page="page"
            :stats="stats"
            :agents="agents"
            :audit="audit"
            :pending="pending"
            :history="history"
            :busy="stateBusy"
            :logout-busy="logoutBusy"
            :glyph="glyph"
            :focused="focused"
            :live="live"
            :usable="usable"
            :format-time="formatTime"
            :action-label="actionLabel"
            :grant-status="grantStatus"
            :remaining-text="remainingText"
            @refresh="refresh"
            @grant="planGrant"
            @agent-add="openAgent"
            @agent-toggle="planToggle('agent', $event)"
          />
          <DeviceManagement
            v-else-if="page === 'devices'"
            :tab="deviceTab"
            :pending="pendingPairs"
            :approved="approvedPairs"
            :devices="registeredDevices"
            :history="pairHistory"
            :pairing="pairing"
            :pending-count="pendingPairCount"
            :trusted-pair-count="trustedPairCount"
            :device-count="deviceCount"
            :limit="pendingDeviceLimit"
            :pair-page="pairPage"
            :pair-page-count="pairPageCount"
            :device-page="devicePage"
            :device-page-count="devicePageCount"
            :page-size="PAGE_SIZE"
            :focused="focused"
            :status="pairStatus"
            :fingerprint="pairFingerprint"
            :format-time="formatTime"
            :remaining="remainingText"
            :busy="stateBusy || logoutBusy"
            :reload="refresh"
            @tab="changeDeviceTab"
            @page="changeListPage"
            @pair-settings="openPairSettings"
            @pair-disable="planPairSettings(false)"
            @decide="planPair"
            @toggle="planToggle('device', $event)"
            @remove="planDeviceRemove"
          />
          <NotificationSettings
            v-else-if="page === 'notifications'"
            :api="api"
            :locked="logoutBusy"
          />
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
          匹配码可手动输入，也可随机生成并复制，可用于多台新设备的登记，直到你更换或关闭。它只允许提交设备信任申请，不直接授予访问权限。保存后不会再次显示，请先自行妥善保存。
        </p>
        <NForm @submit.prevent="planPairSettings(true)">
          <NFormItem label="新匹配码">
            <NInput
              v-model:value="pairCode"
              @update:value="onPairCodeEdited"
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
          <div class="pair-code-tools">
            <NButton
              data-testid="pair-generate"
              secondary
              @click="generatePairCode"
            >
              随机生成
            </NButton>
            <NButton
              data-testid="pair-copy"
              :disabled="!pairCode"
              @click="copyPairCode"
            >
              复制匹配码
            </NButton>
          </div>
          <NAlert
            v-if="pairCodeFeedback"
            type="info"
            role="status"
            data-testid="pair-code-feedback"
            class="feedback"
          >
            {{ pairCodeFeedback }}
          </NAlert>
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
    </div>
  </NConfigProvider>
</template>
