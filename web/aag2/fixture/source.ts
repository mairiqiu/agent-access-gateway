// Fixture ONLY. This module is not imported by the Worker UI entry point.
// It operates entirely on synthetic rows in memory and cannot send requests.
import {
  type GatewaySource,
  type Snapshot,
  type Intent,
  type Resource,
  hasLiveExpiry,
} from "../models";

export const FIXTURE_PASSWORD = "aag2-fixture-demo-only";
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
const id = (n: number) => n.toString(16).padStart(32, "0");
const future = () => iso(30 * 60_000),
  soon = () => iso(2 * 60 * 60_000),
  past = () => iso(-60_000);
const sha = (suffix: string) =>
  "SHA256:M1Qe9dTzALvYF3UJKhqx28Rz0vID4cYEhL9l" +
  suffix.padEnd(7, "x").slice(0, 7);
const devices: Snapshot["devices"] = [
  {
    id: id(101),
    name: "NAS 演示机",
    fingerprint: sha("AB12xy"),
    trust: "trusted",
    registeredAt: iso(-5 * 86400_000),
    expiresAt: null,
  },
  {
    id: id(102),
    name: "VPS 演示机",
    fingerprint: sha("CD34xy"),
    trust: "pending",
    registeredAt: iso(-180_000),
    expiresAt: soon(),
  },
  {
    id: id(103),
    name: "旧测试机",
    fingerprint: sha("EF56xy"),
    trust: "revoked",
    registeredAt: iso(-14 * 86400_000),
    expiresAt: null,
  },
];
const agents: Snapshot["agents"] = [
  {
    id: id(201),
    name: "Dot 测试身份",
    fingerprint: sha("XY12ab"),
    trust: "trusted",
    registeredAt: iso(-4 * 86400_000),
  },
  {
    id: id(202),
    name: "Muse 测试身份",
    fingerprint: sha("WZ34cd"),
    trust: "trusted",
    registeredAt: iso(-8 * 86400_000),
  },
  {
    id: id(203),
    name: "已撤销身份",
    fingerprint: sha("NP56qr"),
    trust: "revoked",
    registeredAt: iso(-12 * 86400_000),
  },
];
const sessions: Snapshot["sessions"] = [
  {
    id: id(301),
    agentId: id(201),
    deviceId: id(101),
    fingerprint: sha("ONE23A"),
    workspace: "workspace-demo-dot",
    state: "pending",
    runtimeState: "unknown",
    createdAt: iso(-120_000),
    expiresAt: future(),
  },
  {
    id: id(302),
    agentId: id(202),
    deviceId: id(101),
    fingerprint: sha("TWO23B"),
    workspace: "workspace-demo-muse",
    state: "active",
    runtimeState: "running",
    createdAt: iso(-300_000),
    expiresAt: future(),
  },
  {
    id: id(303),
    agentId: id(201),
    deviceId: id(101),
    fingerprint: sha("THR23C"),
    workspace: "workspace-demo-dot",
    state: "revoked",
    runtimeState: "unknown",
    createdAt: iso(-3600_000),
    expiresAt: past(),
  },
];
const resources: Resource[] = [
  {
    id: id(401),
    deviceId: id(101),
    name: "示例资料目录",
    kind: "directory",
    sourcePath: "/srv/aag-fixture/documents",
    sandboxPath: "/aag/grants/" + id(401),
    maxMode: "ro",
    maxTtlSeconds: 3600,
  },
  {
    id: id(402),
    deviceId: id(101),
    name: "示例工作目录",
    kind: "directory",
    sourcePath: "/srv/aag-fixture/project",
    sandboxPath: "/aag/grants/" + id(402),
    maxMode: "rw",
    maxTtlSeconds: 1800,
  },
  {
    id: id(403),
    deviceId: id(101),
    name: "读取测试标记权限",
    kind: "command",
    action: "fixture-stat",
    parameters: { target: "host-private-marker" },
    maxMode: "once",
    maxTtlSeconds: 180,
    eligibleForAllow: false,
  },
];
const grants: Snapshot["directoryGrants"] = [
  {
    id: id(501),
    agentId: id(202),
    deviceId: id(101),
    sessionId: id(302),
    resourceId: id(401),
    sourcePath: resources[0].sourcePath!,
    sandboxPath: resources[0].sandboxPath!,
    mode: "ro",
    state: "pending",
    reason: "查看演示资料目录",
    requestedAt: iso(-90_000),
    expiresAt: future(),
  },
  {
    id: id(502),
    agentId: id(202),
    deviceId: id(101),
    sessionId: id(302),
    resourceId: id(402),
    sourcePath: resources[1].sourcePath!,
    sandboxPath: resources[1].sandboxPath!,
    mode: "rw",
    state: "approved",
    reason: "编辑演示工作区文件",
    requestedAt: iso(-300_000),
    expiresAt: future(),
  },
  {
    id: id(503),
    agentId: id(201),
    deviceId: id(101),
    sessionId: id(303),
    resourceId: id(401),
    sourcePath: resources[0].sourcePath!,
    sandboxPath: resources[0].sandboxPath!,
    mode: "ro",
    state: "revoked",
    requestedAt: iso(-86400_000),
    expiresAt: past(),
  },
];
const privilegeRequests: Snapshot["privilegeRequests"] = [
  {
    id: id(601),
    agentId: id(202),
    deviceId: id(101),
    sessionId: id(302),
    resourceId: id(403),
    kind: "command",
    mode: "once",
    actionId: "fixture-stat",
    description: "仅查询测试标记文件权限位",
    parameters: { target: "host-private-marker" },
    reason: "确认隔离夹具中的文件权限",
    requestedAt: iso(-40_000),
    expiresAt: iso(180_000),
    state: "pending",
    verifiedAction: true,
  },
  {
    id: id(602),
    agentId: id(201),
    deviceId: id(101),
    sessionId: id(303),
    resourceId: id(403),
    kind: "command",
    mode: "once",
    actionId: "fixture-stat",
    description: "仅查询测试标记文件权限位",
    parameters: { target: "host-private-marker" },
    reason: "隔离验收",
    requestedAt: iso(-3600_000),
    expiresAt: past(),
    state: "consumed",
    verifiedAction: true,
  },
];
const privilegePolicies: Snapshot["privilegePolicies"] = [
  {
    id: id(701),
    agentId: id(202),
    deviceId: id(101),
    resourceId: id(403),
    actionId: "fixture-stat",
    description: "读取测试标记权限",
    parameters: { target: "host-private-marker" },
    decision: "approve",
    eligibleForAllow: false,
    maxTtlSeconds: 180,
  },
];
const accessPolicies: Snapshot["accessPolicies"] = [
  {
    id: id(710),
    agentId: id(201),
    deviceId: id(101),
    resourceId: null,
    kind: "session",
    mode: "shell",
    decision: "approve",
    maxTtlSeconds: 3600,
    status: "enabled",
  },
  {
    id: id(711),
    agentId: id(202),
    deviceId: id(101),
    resourceId: null,
    kind: "session",
    mode: "shell",
    decision: "approve",
    maxTtlSeconds: 3600,
    status: "enabled",
  },
  {
    id: id(712),
    agentId: id(202),
    deviceId: id(101),
    resourceId: id(401),
    kind: "directory",
    mode: "ro",
    decision: "approve",
    maxTtlSeconds: 3600,
    status: "enabled",
  },
];
const audit: Snapshot["audit"] = [
  {
    id: id(801),
    kind: "device-trusted",
    subject: "NAS 演示机",
    detail: "人工确认完整设备指纹（演示）",
    at: iso(-600_000),
  },
  {
    id: id(802),
    kind: "session-approved",
    subject: "Muse 测试身份",
    detail: "批准隔离工作区许可（演示）",
    at: iso(-300_000),
  },
  {
    id: id(803),
    kind: "directory-requested",
    subject: "示例资料目录",
    detail: "只读 RO，请求待审批（演示）",
    at: iso(-90_000),
  },
  {
    id: id(804),
    kind: "command-requested",
    subject: "fixture-stat",
    detail: "固定测试动作，等待批准（演示）",
    at: iso(-40_000),
  },
].reverse();

const copy = <T>(value: T): T => structuredClone(value);
const fail = (status: number, message: string): never => {
  throw Object.assign(new Error(message), { status });
};
export function createFixtureSource(): GatewaySource {
  const state = {
    devices: copy(devices) as Snapshot["devices"][number][],
    agents: copy(agents) as Snapshot["agents"][number][],
    sessions: copy(sessions) as Snapshot["sessions"][number][],
    directoryGrants: copy(grants) as Snapshot["directoryGrants"][number][],
    privilegeRequests: copy(
      privilegeRequests,
    ) as Snapshot["privilegeRequests"][number][],
    privilegePolicies: copy(
      privilegePolicies,
    ) as Snapshot["privilegePolicies"][number][],
    resources: copy(resources).map((r) => ({
      ...r,
      status: "enabled" as const,
    })) as Resource[],
    accessPolicies: copy(
      accessPolicies,
    ) as Snapshot["accessPolicies"][number][],
    audit: copy(audit) as Snapshot["audit"][number][],
  };
  let authenticated = false,
    matchingConfigured = true,
    seq = 1000;
  const owner = () => {
    if (!authenticated) fail(401, "演示会话已退出");
  };
  const trust = (agentId: string, deviceId: string) =>
    state.agents.some((a) => a.id === agentId && a.trust === "trusted") &&
    state.devices.some((d) => d.id === deviceId && d.trust === "trusted");
  const liveSession = (id: string, agentId: string, deviceId: string) =>
    state.sessions.some(
      (s) =>
        s.id === id &&
        s.agentId === agentId &&
        s.deviceId === deviceId &&
        s.state === "active" &&
        hasLiveExpiry(s.expiresAt),
    );
  const record = (event: string, subject: string) =>
    state.audit.unshift({
      id: id(seq++),
      kind: event,
      subject,
      detail: "隔离演示，仅模拟控制面记录",
      at: iso(0),
    });
  const find = <T extends { id: string }>(rows: T[], key: string): T => {
    const row = rows.find((r) => r.id === key);
    if (!row) fail(404, "演示记录不存在");
    return row!;
  };
  const decide = (
    row: { state: string; expiresAt: string },
    decision: "approve" | "reject" | "revoke",
    approve: string,
    deny: string,
  ) => {
    if (decision === "approve" || decision === "reject") {
      if (row.state !== "pending" || !hasLiveExpiry(row.expiresAt))
        fail(409, "申请已改变或过期");
      row.state = decision === "approve" ? approve : deny;
    } else {
      if (
        !["active", "approved"].includes(row.state) ||
        !hasLiveExpiry(row.expiresAt)
      )
        fail(409, "许可不再有效");
      row.state = "revoked";
    }
  };
  const channels = ["bark", "telegram", "pushplus", "serverchan"].map(
    (provider) => ({
      provider,
      enabled: false,
      configured: false,
      source: "none",
      rev: 1,
      barkMode: "custom",
      linkOrigin: null,
    }),
  );
  return {
    fixture: true,
    async authStatus() {
      return { configured: true, authenticated };
    },
    async login(p) {
      if (p !== FIXTURE_PASSWORD) fail(401, "仅使用页面提供的演示密码");
      authenticated = true;
    },
    async logout() {
      authenticated = false;
    },
    async snapshot() {
      owner();
      return copy(state);
    },
    async perform(cmd: Intent) {
      owner();
      switch (cmd.kind) {
        case "trust":
          if (cmd.subject === "device") {
            const row = find(state.devices, cmd.id);
            if (cmd.decision === "revoke") {
              if (row.trust !== "trusted") fail(409, "设备未信任");
              row.trust = "revoked";
            } else {
              if (
                row.trust !== "pending" ||
                !row.expiresAt ||
                !hasLiveExpiry(row.expiresAt)
              )
                fail(409, "设备申请无效");
              row.trust = cmd.decision === "approve" ? "trusted" : "rejected";
            }
          } else {
            const row = find(state.agents, cmd.id);
            if (row.trust !== "trusted" || cmd.decision !== "revoke")
              fail(409, "身份不可操作");
            row.trust = "revoked";
          }
          record("trust-" + cmd.decision, cmd.id);
          break;
        case "agent_add": {
          if (
            !cmd.name.trim() ||
            !/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?:\s[^\r\n]*)?$/.test(
              cmd.publicKey,
            )
          )
            fail(400, "演示必须提供 OpenSSH Ed25519 公钥");
          state.agents.push({
            id: id(seq++),
            name: cmd.name,
            fingerprint: sha("DEMONLY"),
            trust: "trusted",
            registeredAt: iso(0),
          });
          record("agent-added", cmd.name);
          break;
        }
        case "session_decision": {
          const row = find(state.sessions, cmd.id);
          if (cmd.decision === "approve" && !trust(row.agentId, row.deviceId))
            fail(403, "身份或设备不可用");
          decide(row, cmd.decision, "active", "rejected");
          if (cmd.decision === "revoke") row.runtimeState = "stop_pending";
          record("session-" + cmd.decision, cmd.id);
          break;
        }
        case "directory_decision": {
          const row = find(state.directoryGrants, cmd.id);
          if (
            cmd.decision === "approve" &&
            (!trust(row.agentId, row.deviceId) ||
              !liveSession(row.sessionId, row.agentId, row.deviceId) ||
              !row.sourcePath ||
              !row.sandboxPath)
          )
            fail(403, "尚无有效授权或准确路径");
          decide(row, cmd.decision, "approved", "denied");
          record("directory-" + cmd.decision, cmd.id);
          break;
        }
        case "privilege_decision": {
          const row = find(state.privilegeRequests, cmd.id);
          if (
            cmd.decision === "approve" &&
            (!row.verifiedAction ||
              row.actionId !== "fixture-stat" ||
              row.parameters.target !== "host-private-marker" ||
              !trust(row.agentId, row.deviceId) ||
              !liveSession(row.sessionId, row.agentId, row.deviceId))
          )
            fail(403, "固定操作未验证或身份不可用");
          decide(row, cmd.decision, "approved", "denied");
          record("privilege-" + cmd.decision, cmd.id);
          break;
        }
        case "policy_add": {
          const res = find(state.resources, cmd.resourceId);
          if (
            res.kind !== "command" ||
            res.action !== "fixture-stat" ||
            res.deviceId !== cmd.deviceId ||
            !trust(cmd.agentId, cmd.deviceId) ||
            cmd.decision === "allow" ||
            cmd.maxTtlSeconds < 1 ||
            cmd.maxTtlSeconds > res.maxTtlSeconds
          )
            fail(403, "策略必须限定固定操作，禁止自动允许");
          if (
            state.privilegePolicies.some(
              (p) =>
                p.agentId === cmd.agentId &&
                p.resourceId === cmd.resourceId &&
                p.deviceId === cmd.deviceId,
            )
          )
            fail(409, "已有同范围策略");
          state.privilegePolicies.push({
            id: id(seq++),
            agentId: cmd.agentId,
            deviceId: cmd.deviceId,
            resourceId: res.id,
            actionId: res.action,
            description: res.name,
            parameters: res.parameters || {},
            decision: cmd.decision,
            eligibleForAllow: false,
            maxTtlSeconds: cmd.maxTtlSeconds,
          });
          record("policy-added", cmd.resourceId);
          break;
        }
        case "policy_delete":
          find(state.privilegePolicies, cmd.id);
          state.privilegePolicies = state.privilegePolicies.filter(
            (p) => p.id !== cmd.id,
          );
          record("policy-deleted", cmd.id);
          break;
        case "resource_add": {
          if (
            !state.devices.some(
              (d) => d.id === cmd.deviceId && d.trust === "trusted",
            )
          )
            fail(403, "设备未信任");
          const key = id(seq++);
          if (cmd.resourceKind === "directory") {
            if (
              !/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(
                cmd.sourcePath,
              ) ||
              cmd.sourcePath.split("/").some((s) => s === "." || s === "..")
            )
              fail(400, "目录必须是明确绝对路径");
            state.resources.push({
              id: key,
              deviceId: cmd.deviceId,
              name: cmd.name,
              kind: "directory",
              sourcePath: cmd.sourcePath,
              sandboxPath: "/aag/grants/" + key,
              maxMode: cmd.maxMode,
              maxTtlSeconds: cmd.maxTtlSeconds,
              status: "enabled",
            });
          } else {
            state.resources.push({
              id: key,
              deviceId: cmd.deviceId,
              name: cmd.name,
              kind: "command",
              action: "fixture-stat",
              parameters: { target: "host-private-marker" },
              eligibleForAllow: false,
              maxMode: "once",
              maxTtlSeconds: cmd.maxTtlSeconds,
              status: "enabled",
            });
          }
          record("resource-added", key);
          break;
        }
        case "resource_delete": {
          const row = find(state.resources, cmd.id);
          if (row.status === "disabled") fail(409, "资源已停用");
          row.status = "disabled";
          record("resource-disabled", cmd.id);
          break;
        }
        case "access_policy_add": {
          if (!trust(cmd.agentId, cmd.deviceId)) fail(403, "设备或身份不可用");
          if (cmd.scope === "directory") {
            const row = find(state.resources, cmd.resourceId!);
            if (
              row.kind !== "directory" ||
              row.status === "disabled" ||
              row.deviceId !== cmd.deviceId ||
              cmd.maxTtlSeconds > row.maxTtlSeconds ||
              (cmd.mode === "rw" && row.maxMode !== "rw")
            )
              fail(403, "目录或模式不可用");
          }
          if (
            state.accessPolicies.some(
              (p) =>
                p.agentId === cmd.agentId &&
                p.deviceId === cmd.deviceId &&
                p.resourceId === cmd.resourceId &&
                p.mode === cmd.mode &&
                p.status === "enabled",
            )
          )
            fail(409, "已有同范围策略");
          state.accessPolicies.push({
            id: id(seq++),
            agentId: cmd.agentId,
            deviceId: cmd.deviceId,
            resourceId: cmd.resourceId,
            kind: cmd.scope,
            mode: cmd.mode,
            decision: cmd.decision,
            maxTtlSeconds: cmd.maxTtlSeconds,
            status: "enabled",
          });
          record("access-policy-added", cmd.deviceId);
          break;
        }
        case "access_policy_delete": {
          const row = find(state.accessPolicies, cmd.id);
          if (row.status === "disabled") fail(409, "已停用");
          row.status = "disabled";
          record("access-policy-disabled", cmd.id);
          break;
        }
        default:
          fail(403, "演示不允许未定义操作");
      }
    },
    async pairing() {
      owner();
      return { configured: matchingConfigured };
    },
    async changePairing(body) {
      owner();
      if ("generate" in body) {
        matchingConfigured = true;
        return {
          configured: true,
          matchingCode: "fixture-generated-example-only",
        };
      }
      if (body.matchingCode.length < 16) fail(400, "至少 16 字符");
      matchingConfigured = true;
      return { configured: true };
    },
    async notifications(path, payload) {
      owner();
      if (path !== "/admin/notifications") fail(404, "演示接口不存在");
      if (payload == null) return { channels: copy(channels) };
      const p = payload as {
        provider: string;
        op: string;
        rev: number;
        enabled?: boolean;
        barkMode?: string;
        linkOrigin?: string | null;
        credentials?: unknown;
      };
      const row = channels.find((c) => c.provider === p.provider);
      if (!row || row.rev !== p.rev) fail(409, "模拟版本冲突");
      if (p.op === "test") return { status: "simulated" }; // never claim provider delivery
      if (p.op === "clear") {
        row!.enabled = false;
        row!.configured = false;
        row!.source = "none";
      } else if (p.op === "save") {
        row!.configured = Boolean(p.credentials) || row!.configured;
        row!.enabled = Boolean(p.enabled) && row!.configured;
        row!.source = row!.configured ? "settings" : "none";
        if (p.barkMode) row!.barkMode = p.barkMode;
        if (p.linkOrigin !== undefined) row!.linkOrigin = p.linkOrigin as null;
      } else fail(400, "无效演示操作");
      row!.rev++;
      return { channel: copy(row) };
    },
  };
}
