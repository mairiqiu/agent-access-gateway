// AAG Hub 2.0 candidate.1 normalized transport. No legacy compatibility,
// fixture state or runtime grants can be created by this browser adapter.
import {
  type GatewaySource,
  type Snapshot,
  type WireList,
  type Intent,
  type Device,
  type Agent,
  type Session,
  type DirectoryGrant,
  type PrivilegeRequest,
  type PrivilegePolicy,
  type Resource,
  type AccessPolicy,
  type Audit,
  type RequestState,
} from "./models";
import { validAbsolutePath } from "./intent";
export const HUB_CONTRACT = "aag-hub/2.0-candidate.2";
const COLLECTIONS: WireList[] = [
  "devices",
  "agents",
  "sessions",
  "requests",
  "resources",
  "policies",
  "audit",
];
type Row = Record<string, unknown>;
type RawLists = Record<WireList, Row[]>;
type CursorMap = Record<WireList, string | null>;
const blank = <T>(value: () => T) =>
  Object.fromEntries(COLLECTIONS.map((k) => [k, value()])) as Record<
    WireList,
    T
  >;
const malformed = () => {
  throw new Error("授权中心返回未知或不完整的数据，已停止操作。");
};
const record = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : malformed();
const id = (v: unknown): string =>
  typeof v === "string" && /^[a-f0-9]{32}$/.test(v) ? v : malformed();
const text = (v: unknown, max = 1024): string =>
  typeof v === "string" &&
  v.length <= max &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)
    ? v
    : malformed();
const fp = (v: unknown): string =>
  typeof v === "string" && /^SHA256:[A-Za-z0-9+/]{43}$/.test(v)
    ? v
    : malformed();
const iso = (v: unknown): string =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 8.64e15
    ? new Date(v).toISOString()
    : malformed();
const nullableTime = (v: unknown): string | null =>
  v === null ? null : iso(v);
const enumOf = <T extends string>(v: unknown, allowed: readonly T[]): T =>
  allowed.includes(v as T) ? (v as T) : malformed();
const ttl = (v: unknown, max = 86400): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= max
    ? v
    : malformed();
const status = (v: unknown) => enumOf(v, ["enabled", "disabled"] as const);
const decision = (v: unknown) =>
  (({ allow: "allow", ask: "approve", deny: "deny" }) as const)[
    enumOf(v, ["allow", "ask", "deny"] as const)
  ];
const requestState = (x: unknown): RequestState => {
  const s = enumOf(x, [
    "pending",
    "approved",
    "rejected",
    "revoked",
    "expired",
    "consumed",
  ] as const);
  return s === "rejected" ? "denied" : s;
};
const scope = (r: Row) => ({
  id: id(r.id),
  deviceId: id(r.device_id),
  agentId: id(r.agent_id),
});
const resourcePath = (val: unknown): string | null =>
  validAbsolutePath(val) ? val : null;
function ack<T extends string>(
  r: Row,
  allowed: readonly T[],
): { hostOutcome: T | null; outcomeAt: string | null } {
  const outcome = r.host_outcome,
    at = r.host_outcome_at;
  if (
    !allowed.includes(outcome as T) ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    at > 8.64e15
  )
    return { hostOutcome: null, outcomeAt: null };
  return { hostOutcome: outcome as T, outcomeAt: iso(at) };
}
const fixedParams = { target: "host-private-marker" } as const;
export function normalize(raw: RawLists, more: WireList[] = []): Snapshot {
  const devices: Device[] = raw.devices.map((r) => ({
    id: id(r.id),
    name: text(r.name, 64),
    fingerprint: fp(r.fingerprint),
    trust: enumOf(r.status, [
      "pending",
      "trusted",
      "rejected",
      "revoked",
    ] as const),
    registeredAt: iso(r.created_at),
    expiresAt: nullableTime(r.expires_at),
  }));
  const agents: Agent[] = raw.agents.map((r) => ({
    id: id(r.id),
    name: text(r.name, 64),
    fingerprint: fp(r.fingerprint),
    trust:
      enumOf(r.status, ["enabled", "revoked"] as const) === "enabled"
        ? "trusted"
        : "revoked",
    registeredAt: iso(r.created_at),
  }));
  const sessions: Session[] = raw.sessions.map((r) => {
    const a = ack(r, ["stopped"] as const);
    return {
      ...scope(r),
      fingerprint: fp(r.fingerprint),
      workspace: text(r.workspace, 256),
      state: enumOf(r.status, [
        "pending",
        "active",
        "rejected",
        "revoked",
        "expired",
      ] as const),
      runtimeState: a.hostOutcome === "stopped" ? "stopped" : "unknown",
      outcomeAt: a.outcomeAt,
      createdAt: iso(r.created_at),
      expiresAt: iso(r.expires_at),
    };
  });
  const resources: Resource[] = raw.resources.map((r) => {
    const key = id(r.id),
      kind = enumOf(r.kind, ["directory", "command"] as const),
      common = {
        id: key,
        deviceId: id(r.device_id),
        name: text(r.name, 64),
        kind,
        status: status(r.status),
        maxTtlSeconds: ttl(r.max_ttl_seconds, kind === "command" ? 300 : 86400),
      };
    if (kind === "directory") {
      const path = resourcePath(r.path),
        mount =
          r.mount_path === "/aag/grants/" + key ? r.mount_path : undefined;
      return {
        ...common,
        sourcePath: path || undefined,
        sandboxPath: mount,
        maxMode: enumOf(r.max_mode, ["ro", "rw"] as const),
      };
    }
    return {
      ...common,
      action: text(r.action, 64),
      parameters: r.action === "fixture-stat" ? fixedParams : undefined,
      maxMode: enumOf(r.max_mode, ["once"] as const),
      eligibleForAllow: false,
    };
  });
  const byResource = new Map(resources.map((r) => [r.id, r]));
  const directoryGrants: DirectoryGrant[] = [],
    privilegeRequests: PrivilegeRequest[] = [],
    privilegePolicies: PrivilegePolicy[] = [],
    accessPolicies: AccessPolicy[] = [];
  for (const r of raw.requests) {
    const common = {
      ...scope(r),
      sessionId: id(r.session_id),
      resourceId: id(r.resource_id),
      requestedAt: iso(r.created_at),
      expiresAt: iso(r.expires_at),
      state: requestState(r.status),
    };
    const kind = enumOf(r.kind, ["directory", "command"] as const);
    if (kind === "directory") {
      directoryGrants.push({
        ...common,
        sourcePath: resourcePath(r.path),
        sandboxPath:
          r.mount_path === "/aag/grants/" + common.resourceId
            ? r.mount_path
            : null,
        mode: enumOf(r.mode, ["ro", "rw"] as const),
        ...ack(r, ["mounted", "removed"] as const),
      });
    } else {
      const action = text(r.action, 64),
        res = byResource.get(common.resourceId);
      const verifiedAction =
        action === "fixture-stat" &&
        res?.kind === "command" &&
        res?.action === action &&
        res.deviceId === common.deviceId &&
        res.status === "enabled";
      privilegeRequests.push({
        ...common,
        kind: "command",
        actionId: action,
        mode: enumOf(r.mode, ["once"] as const),
        description: res?.name || "固定操作资源未加载",
        parameters: action === "fixture-stat" ? fixedParams : {},
        reason: "未提供",
        verifiedAction,
        ...ack(r, ["completed", "failed"] as const),
      });
    }
  }
  for (const r of raw.policies) {
    const kind = enumOf(r.kind, ["session", "directory", "command"] as const),
      base = {
        ...scope(r),
        decision: decision(r.effect),
        status: status(r.status),
        maxTtlSeconds: ttl(r.max_ttl_seconds, kind === "command" ? 300 : 86400),
      };
    if (kind === "command") {
      const resourceId = id(r.resource_id),
        res = byResource.get(resourceId);
      enumOf(r.mode, ["once"] as const);
      privilegePolicies.push({
        ...base,
        resourceId,
        actionId: res?.action || "未加载固定资源",
        description: res?.name || "未加载固定资源",
        parameters: res?.action === "fixture-stat" ? fixedParams : {},
        eligibleForAllow: false,
      });
    } else if (kind === "session") {
      if (r.resource_id !== null) malformed();
      accessPolicies.push({
        ...base,
        kind,
        resourceId: null,
        mode: enumOf(r.mode, ["shell"] as const),
      });
    } else
      accessPolicies.push({
        ...base,
        kind,
        resourceId: id(r.resource_id),
        mode: enumOf(r.mode, ["ro", "rw"] as const),
      });
  }
  const audit: Audit[] = raw.audit.map((r) => ({
    id:
      typeof r.id === "string" && /^\d{1,16}$/.test(r.id) ? r.id : malformed(),
    kind: text(r.kind, 128),
    subject: text(r.subject, 512),
    detail: text(r.detail, 4096),
    at: iso(r.at),
    deviceId: r.device_id == null ? null : id(r.device_id),
    agentId: r.agent_id == null ? null : id(r.agent_id),
    sessionId: r.session_id == null ? null : id(r.session_id),
    resourceId: r.resource_id == null ? null : id(r.resource_id),
    mode: r.mode == null ? null : text(r.mode, 16),
    action: r.action == null ? null : text(r.action, 64),
  }));
  return {
    devices,
    agents,
    sessions,
    directoryGrants,
    privilegeRequests,
    privilegePolicies,
    resources,
    accessPolicies,
    audit,
    more,
  };
}
const localized: Record<number, string> = {
  400: "请求参数未通过服务端校验。",
  401: "登录已过期，请重新登录。",
  403: "授权中心已拒绝本次操作。",
  404: "记录或功能不存在。",
  409: "状态已变化，请刷新核对后重试。",
  410: "记录已失效。",
  429: "操作过于频繁，请稍后重试。",
  503: "授权中心暂时不可用。",
};
export function createWireSource(
  ownerBase: string,
  transport: typeof fetch = window.fetch.bind(window),
): GatewaySource {
  if (!/^\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(ownerBase))
    throw Error("无效的管理入口");
  const admin = "/api/v2/admin";
  let csrf = "",
    raw: RawLists = blank(() => []),
    cursors: CursorMap = blank(() => null);
  const clear = () => {
    csrf = "";
    raw = blank(() => []);
    cursors = blank(() => null);
  };
  async function call(
    path: string,
    method = "GET",
    payload?: unknown,
    auth = true,
  ): Promise<Row> {
    // All destinations are fixed relative URLs, not any address supplied by rows.
    const mutating = method !== "GET";
    if (auth && mutating && !csrf)
      throw Object.assign(new Error(localized[401]), { status: 401 });
    const headers: Record<string, string> = { Accept: "application/json" };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (auth && mutating) headers["X-AAG-CSRF"] = csrf;
    let r: Response;
    try {
      r = await transport(path, {
        method,
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers,
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
    } catch {
      throw Error("无法连接授权中心；结果未确认。");
    }
    if (!r.ok) {
      if (r.status === 401) clear();
      throw Object.assign(
        new Error(localized[r.status] || "授权请求未成功，请刷新确认。"),
        { status: r.status },
      );
    }
    return record(await r.json());
  }
  async function getPage(kind: WireList, cursor: string | null) {
    const query =
      "?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
    const response = await call(admin + "/" + kind + query);
    if (!Array.isArray(response.items) || response.items.length > 100)
      malformed();
    const next = response.next_cursor;
    if (
      next !== null &&
      (typeof next !== "string" ||
        !/^\d{1,16}$/.test(next) ||
        !Number.isSafeInteger(Number(next)) ||
        next === cursor ||
        (cursor && Number(next) >= Number(cursor)))
    )
      malformed();
    const items = (response.items as unknown[]).map(record);
    const keys = items.map((x) =>
      kind === "audit" ? text(x.id, 16) : id(x.id),
    );
    if (new Set(keys).size !== keys.length) malformed();
    return { items, next: next as string | null };
  }
  function assignAuth(v: Row) {
    if (v.authenticated === true || v.ok === true) {
      if (typeof v.csrf !== "string" || !v.csrf || v.csrf.length > 512)
        malformed();
      csrf = v.csrf as string;
    }
  }
  function view() {
    return normalize(
      raw,
      COLLECTIONS.filter((k) => !!cursors[k]),
    );
  }
  return {
    fixture: false,
    async authStatus() {
      const v = await call(ownerBase + "/auth/status", "GET", undefined, false);
      if (
        typeof v.configured !== "boolean" ||
        typeof v.authenticated !== "boolean"
      )
        return malformed();
      if (!v.authenticated) clear();
      else assignAuth(v);
      return { configured: v.configured, authenticated: v.authenticated };
    },
    async login(password) {
      const v = await call(
        ownerBase + "/auth/login",
        "POST",
        { password },
        false,
      );
      if (v.ok !== true) malformed();
      assignAuth(v);
    },
    async logout() {
      await call(ownerBase + "/auth/logout", "POST", {});
      clear();
    },
    async snapshot() {
      if (!csrf)
        throw Object.assign(new Error(localized[401]), { status: 401 });
      const pages = await Promise.all(COLLECTIONS.map((k) => getPage(k, null)));
      raw = Object.fromEntries(
        COLLECTIONS.map((k, i) => [k, pages[i].items]),
      ) as RawLists;
      cursors = Object.fromEntries(
        COLLECTIONS.map((k, i) => [k, pages[i].next]),
      ) as CursorMap;
      return view();
    },
    async loadMore(kind) {
      if (!COLLECTIONS.includes(kind) || !cursors[kind]) return view();
      const page = await getPage(kind, cursors[kind]);
      const already = new Set(raw[kind].map((row) => row.id));
      raw[kind] = [
        ...raw[kind],
        ...page.items.filter((row) => !already.has(row.id)),
      ];
      cursors[kind] = page.next;
      return view();
    },
    async perform(cmd: Intent) {
      let path = "",
        method = "POST",
        payload: unknown = {};
      const effect = (s: string) => (s === "approve" ? "ask" : s);
      switch (cmd.kind) {
        case "trust":
          path =
            (cmd.subject === "device" ? "devices" : "agents") +
            "/" +
            id(cmd.id) +
            "/" +
            cmd.decision;
          break;
        case "agent_add":
          path = "agents";
          payload = { name: cmd.name, public_key: cmd.publicKey };
          break;
        case "session_decision":
          path = "sessions/" + id(cmd.id) + "/" + cmd.decision;
          break;
        case "directory_decision":
        case "privilege_decision":
          path = "requests/" + id(cmd.id) + "/" + cmd.decision;
          break;
        case "resource_add":
          path = "resources";
          payload = {
            device_id: id(cmd.deviceId),
            name: cmd.name,
            kind: cmd.resourceKind,
            max_mode: cmd.maxMode,
            max_ttl_seconds: cmd.maxTtlSeconds,
            ...(cmd.resourceKind === "directory"
              ? { path: cmd.sourcePath }
              : { action: cmd.action }),
          };
          break;
        case "resource_delete":
          path = "resources/" + id(cmd.id);
          method = "DELETE";
          payload = undefined;
          break;
        case "policy_add":
          if (cmd.decision === "allow")
            throw Error("固定特权命令不支持自动允许");
          path = "policies";
          payload = {
            device_id: id(cmd.deviceId),
            agent_id: id(cmd.agentId),
            kind: "command",
            mode: "once",
            resource_id: id(cmd.resourceId),
            effect: effect(cmd.decision),
            max_ttl_seconds: cmd.maxTtlSeconds,
          };
          break;
        case "access_policy_add":
          path = "policies";
          payload = {
            device_id: id(cmd.deviceId),
            agent_id: id(cmd.agentId),
            kind: cmd.scope,
            mode: cmd.mode,
            resource_id: cmd.resourceId ? id(cmd.resourceId) : null,
            effect: effect(cmd.decision),
            max_ttl_seconds: cmd.maxTtlSeconds,
          };
          break;
        case "policy_delete":
        case "access_policy_delete":
          path = "policies/" + id(cmd.id);
          method = "DELETE";
          payload = undefined;
          break;
        default:
          throw Error("未知操作，默认拒绝。");
      }
      const result = await call(admin + "/" + path, method, payload);
      id(result.id);
      enumOf(result.status, [
        "enabled",
        "disabled",
        "active",
        "approved",
        "trusted",
        "rejected",
        "revoked",
      ] as const);
    },
    async pairing() {
      const v = await call(admin + "/pairing");
      if (typeof v.configured !== "boolean") malformed();
      return { configured: v.configured as boolean };
    },
    async changePairing(body) {
      const v = await call(
        admin + "/pairing",
        "POST",
        "generate" in body
          ? { generate: true }
          : { matching_code: body.matchingCode },
      );
      if (v.configured !== true) malformed();
      return {
        configured: true,
        ...(typeof v.matching_code === "string"
          ? { matchingCode: v.matching_code }
          : {}),
      };
    },
    async notifications(path, payload) {
      if (path !== "/admin/notifications") throw Error("未知通知接口");
      return call(
        ownerBase + path,
        payload === undefined ? "GET" : "POST",
        payload,
      );
    },
  };
}
