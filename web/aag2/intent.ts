import { hasLiveExpiry, humanTime, type Intent, type Snapshot } from "./models";
export const validAbsolutePath = (p: unknown): p is string =>
  typeof p === "string" &&
  p.length <= 1024 &&
  p.startsWith("/") &&
  p !== "/" &&
  !/[\\%*?\x00-\x1f\x7f]/.test(p) &&
  p
    .slice(1)
    .split("/")
    .every((x) => !!x && x !== "." && x !== "..");
export const validName = (p: unknown): p is string =>
  typeof p === "string" &&
  p.length >= 1 &&
  p.length <= 64 &&
  p === p.trim() &&
  !/[\x00-\x1f\x7f]/.test(p);
export type Review = {
  title: string;
  warning: string;
  rows: readonly [string, string][];
  danger: boolean;
};
export function reviewIntent(
  s: Snapshot,
  cmd: Intent,
  now = Date.now(),
): Review {
  const guard = (value: boolean): void => {
    if (!value)
      throw Error(
        "状态未知、已变更、无有效许可或范围不明确。请刷新后重新核对。",
      );
  };
  const unique = <T extends { id: string }>(
    list: readonly T[],
    id: string,
  ): T => {
    const rows = list.filter((x) => x.id === id);
    guard(rows.length === 1);
    return rows[0]!;
  };
  const device = (id: string) => unique(s.devices, id),
    agent = (id: string) => unique(s.agents, id);
  const names = (a: string, d: string): [string, string][] => [
    ["Agent 身份", agent(a).name + " · " + a],
    ["设备", device(d).name + " · " + d],
  ];
  const usable = (a: string, d: string) =>
    agent(a).trust === "trusted" && device(d).trust === "trusted";
  const active = (sid: string, a: string, d: string) => {
    const sess = unique(s.sessions, sid);
    return (
      sess.state === "active" &&
      sess.agentId === a &&
      sess.deviceId === d &&
      hasLiveExpiry(sess.expiresAt, now)
    );
  };
  const labels = { approve: "批准", reject: "拒绝", revoke: "撤销" } as const;
  const rows: [string, string][] = [];
  let title = "",
    warning = "",
    danger = false;
  switch (cmd.kind) {
    case "trust": {
      const row = cmd.subject === "device" ? device(cmd.id) : agent(cmd.id);
      if (cmd.decision === "revoke") {
        guard(row.trust === "trusted");
        danger = true;
        warning = "撤销后不得新发许可，已有执行端会话结束需独立确认。";
      } else {
        guard(
          cmd.subject === "device" &&
            row.trust === "pending" &&
            "expiresAt" in row &&
            !!row.expiresAt &&
            hasLiveExpiry(row.expiresAt, now),
        );
        warning =
          "请用设备本地 CLI 显示的完整指纹核对身份。信任设备不代表允许任何操作。";
      }
      guard(/^SHA256:[A-Za-z0-9+/]{43}$/.test(row.fingerprint));
      title =
        labels[cmd.decision] +
        (cmd.subject === "device" ? "设备信任" : "Agent 身份");
      rows.push(
        ["名称", row.name],
        ["ID", row.id],
        ["完整指纹", row.fingerprint],
        ["记录状态", row.trust],
      );
      break;
    }
    case "agent_add":
      guard(
        validName(cmd.name) &&
          typeof cmd.publicKey === "string" &&
          cmd.publicKey.length < 512 &&
          /^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\x00-\x1f\x7f]+)?$/.test(
            cmd.publicKey,
          ),
      );
      title = "登记 Agent 身份";
      warning = "只登记公开密钥；不允许任何默认登录或特权操作。禁止提供私钥。";
      rows.push(["名称", cmd.name], ["OpenSSH Ed25519 公钥", cmd.publicKey]);
      break;
    case "session_decision": {
      const row = unique(s.sessions, cmd.id);
      rows.push(...names(row.agentId, row.deviceId));
      guard(hasLiveExpiry(row.expiresAt, now));
      guard(
        cmd.decision === "revoke"
          ? row.state === "active"
          : row.state === "pending",
      );
      if (cmd.decision === "approve")
        guard(
          usable(row.agentId, row.deviceId) &&
            !!row.workspace &&
            /^SHA256:[A-Za-z0-9+/]{43}$/.test(row.fingerprint),
        );
      title =
        cmd.decision === "revoke"
          ? "强制结束会话（撤销许可）"
          : labels[cmd.decision] + "隔离会话";
      danger = cmd.decision === "revoke";
      warning =
        cmd.decision === "revoke"
          ? "发送许可撤销，Host 下一次验证失败时应结束整个隔离进程组。没有执行端回执，不能视为已确认终止。"
          : "授权仅限指定隔离工作区及有效期，不授予宿主 shell 或目录访问。";
      rows.push(
        ["会话 ID", row.id],
        ["工作区", row.workspace],
        ["身份指纹", row.fingerprint],
        ["许可截止", humanTime(row.expiresAt)],
        [
          "执行端回执",
          row.runtimeState === "stopped" && row.outcomeAt
            ? "主机报告停止 · " + humanTime(row.outcomeAt)
            : "未确认完全停止",
        ],
      );
      break;
    }
    case "directory_decision": {
      const row = unique(s.directoryGrants, cmd.id);
      rows.push(...names(row.agentId, row.deviceId));
      guard(hasLiveExpiry(row.expiresAt, now));
      guard(
        cmd.decision === "revoke"
          ? row.state === "approved"
          : row.state === "pending",
      );
      if (cmd.decision === "approve") {
        const res = unique(s.resources, row.resourceId);
        guard(
          usable(row.agentId, row.deviceId) &&
            active(row.sessionId, row.agentId, row.deviceId) &&
            res.kind === "directory" &&
            res.status !== "disabled" &&
            res.deviceId === row.deviceId &&
            validAbsolutePath(row.sourcePath) &&
            row.sourcePath === res.sourcePath &&
            row.sandboxPath === "/aag/grants/" + row.resourceId &&
            row.sandboxPath === res.sandboxPath &&
            (row.mode === "ro" || (row.mode === "rw" && res.maxMode === "rw")),
        );
      }
      title = labels[cmd.decision] + "目录许可";
      danger =
        cmd.decision === "revoke" ||
        (cmd.decision === "approve" && row.mode === "rw");
      warning =
        cmd.decision === "revoke"
          ? "撤销控制面许可。Host 必须结束现有访问并独立确认；此操作无法恢复已发生的读写。"
          : "仅授权指定目录和隔离区路径，是否实际挂载由 Host 独立验证。读写 RW 会允许修改指定目录。";
      rows.push(
        ["目录申请 ID", row.id],
        ["会话 ID", row.sessionId],
        ["宿主目录", row.sourcePath || "未报告"],
        ["隔离区路径", row.sandboxPath || "未报告"],
        ["模式", row.mode === "ro" ? "只读 RO" : "读写 RW"],
        ["许可截止", humanTime(row.expiresAt)],
        ["原因", row.reason || "未提供"],
      );
      break;
    }
    case "privilege_decision": {
      const row = unique(s.privilegeRequests, cmd.id);
      rows.push(...names(row.agentId, row.deviceId));
      guard(hasLiveExpiry(row.expiresAt, now));
      guard(
        cmd.decision === "revoke"
          ? row.state === "approved"
          : row.state === "pending",
      );
      if (cmd.decision === "approve") {
        const res = unique(s.resources, row.resourceId);
        guard(
          usable(row.agentId, row.deviceId) &&
            active(row.sessionId, row.agentId, row.deviceId) &&
            row.verifiedAction &&
            row.actionId === "fixture-stat" &&
            row.mode === "once" &&
            Object.keys(row.parameters).length === 1 &&
            row.parameters.target === "host-private-marker" &&
            res.kind === "command" &&
            res.action === "fixture-stat" &&
            res.status !== "disabled" &&
            res.deviceId === row.deviceId,
        );
      }
      title = labels[cmd.decision] + "固定特权操作";
      danger = cmd.decision === "approve" || cmd.decision === "revoke";
      warning =
        "只允许已登记固定单次动作；不能传入任意 root shell、命令或参数。批准不等于已经执行。";
      rows.push(
        ["申请 ID", row.id],
        ["会话 ID", row.sessionId],
        ["动作", row.actionId],
        ["参数", JSON.stringify(row.parameters)],
        ["原因", row.reason || "未提供"],
        ["许可截止", humanTime(row.expiresAt)],
      );
      break;
    }
    case "resource_add":
      guard(
        device(cmd.deviceId).trust === "trusted" &&
          validName(cmd.name) &&
          Number.isSafeInteger(cmd.maxTtlSeconds) &&
          cmd.maxTtlSeconds >= 1,
      );
      if (cmd.resourceKind === "directory") {
        guard(
          validAbsolutePath(cmd.sourcePath) &&
            ["ro", "rw"].includes(cmd.maxMode) &&
            cmd.maxTtlSeconds <= 86400,
        );
        rows.push(
          ["宿主目录", cmd.sourcePath],
          ["隔离区路径", "由 Hub 生成 /aag/grants/资源ID"],
        );
      } else {
        guard(
          cmd.action === "fixture-stat" &&
            cmd.maxMode === "once" &&
            cmd.maxTtlSeconds <= 300,
        );
        rows.push(
          ["固定动作", "fixture-stat"],
          ["固定目标", "host-private-marker"],
        );
      }
      title = "声明资源";
      warning =
        "仅创建控制面资源描述。设备端必须独立配置允许列表；此操作不会即时授予权限。";
      rows.push(
        ["设备", device(cmd.deviceId).name + " · " + cmd.deviceId],
        ["名称", cmd.name],
        ["模式上限", cmd.maxMode],
        ["最长有效期", String(cmd.maxTtlSeconds) + " 秒"],
      );
      break;
    case "resource_delete": {
      const row = unique(s.resources, cmd.id);
      guard(row.status !== "disabled");
      title = "停用资源";
      danger = true;
      warning = "停用将使关联许可失效。是否已结束/卸载必须由执行端独立确认。";
      rows.push(
        ["资源", row.name + " · " + row.id],
        ["设备", device(row.deviceId).name + " · " + row.deviceId],
        ["范围", row.sourcePath || row.action || "—"],
      );
      break;
    }
    case "policy_add": {
      const row = unique(s.resources, cmd.resourceId);
      guard(
        usable(cmd.agentId, cmd.deviceId) &&
          row.deviceId === cmd.deviceId &&
          row.kind === "command" &&
          row.action === "fixture-stat" &&
          row.status !== "disabled" &&
          ["deny", "approve"].includes(cmd.decision) &&
          Number.isSafeInteger(cmd.maxTtlSeconds) &&
          cmd.maxTtlSeconds >= 1 &&
          cmd.maxTtlSeconds <= row.maxTtlSeconds &&
          cmd.maxTtlSeconds <= 300,
      );
      title = "新增固定特权策略";
      warning = "默认拒绝。命令只支持拒绝/每次审批，不支持自动允许。";
      rows.push(
        ...names(cmd.agentId, cmd.deviceId),
        ["资源", row.name + " · " + row.id],
        ["动作", "fixture-stat · host-private-marker"],
        ["决策", cmd.decision === "deny" ? "拒绝" : "每次审批"],
        ["最长有效期", String(cmd.maxTtlSeconds) + " 秒"],
      );
      break;
    }
    case "policy_delete": {
      const row = unique(s.privilegePolicies, cmd.id);
      guard(row.status !== "disabled");
      title = "停用特权策略";
      danger = true;
      warning = "关联授权可能失效；不能视为已结束执行。";
      rows.push(
        ...names(row.agentId, row.deviceId),
        ["策略 ID", row.id],
        ["动作", row.actionId],
      );
      break;
    }
    case "access_policy_add": {
      guard(
        usable(cmd.agentId, cmd.deviceId) &&
          Number.isSafeInteger(cmd.maxTtlSeconds) &&
          cmd.maxTtlSeconds >= 1 &&
          cmd.maxTtlSeconds <= 86400 &&
          ["deny", "approve", "allow"].includes(cmd.decision),
      );
      rows.push(...names(cmd.agentId, cmd.deviceId));
      if (cmd.scope === "session") {
        guard(cmd.resourceId === null && cmd.mode === "shell");
        rows.push(["范围", "隔离工作区会话（非宿主 shell）"]);
      } else {
        guard(!!cmd.resourceId);
        const r = unique(s.resources, cmd.resourceId!);
        guard(
          r.kind === "directory" &&
            r.status !== "disabled" &&
            r.deviceId === cmd.deviceId &&
            validAbsolutePath(r.sourcePath) &&
            r.sandboxPath === "/aag/grants/" + r.id &&
            cmd.maxTtlSeconds <= r.maxTtlSeconds &&
            (cmd.mode === "ro" || (cmd.mode === "rw" && r.maxMode === "rw")),
        );
        rows.push(
          ["资源", r.name + " · " + r.id],
          ["宿主目录", r.sourcePath!],
          ["隔离区路径", r.sandboxPath!],
        );
      }
      title = "新增访问策略";
      danger = cmd.decision === "allow";
      warning =
        cmd.decision === "allow"
          ? "明确允许将跳过这个精确范围的逐次审批。不授予其他设备、资源或特权。"
          : "未匹配规则默认拒绝；每次审批仍需管理员明确决定。";
      rows.push(
        ["模式", cmd.mode],
        [
          "决策",
          { deny: "拒绝", approve: "每次审批", allow: "明确允许" }[
            cmd.decision
          ],
        ],
        ["最长有效期", String(cmd.maxTtlSeconds) + " 秒"],
      );
      break;
    }
    case "access_policy_delete": {
      const row = unique(s.accessPolicies, cmd.id);
      guard(row.status === "enabled");
      title = "停用访问策略";
      danger = true;
      warning = "关联授权可能失效；需要 Host 独立确认已停止。";
      rows.push(
        ...names(row.agentId, row.deviceId),
        ["策略 ID", row.id],
        ["资源", row.resourceId || "隔离工作区会话"],
        ["模式", row.mode],
      );
      break;
    }
    default:
      throw Error("不支持的操作，默认拒绝。");
  }
  return { title, rows, warning, danger };
}
