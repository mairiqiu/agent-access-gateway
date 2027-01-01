// Normalized presentation models. They are not a wire or authorization contract.
// The actual Hub is the only authority for trust, policy, grant and session state.
export type UnixIso = string;
export type Trust = "pending" | "trusted" | "rejected" | "revoked";
export type Device = {
  id: string;
  name: string;
  fingerprint: string;
  trust: Trust;
  registeredAt: UnixIso;
  expiresAt: UnixIso | null;
};
export type Agent = {
  id: string;
  name: string;
  fingerprint: string;
  trust: "trusted" | "revoked";
  registeredAt: UnixIso;
};
export type SessionState =
  | "pending"
  | "active"
  | "rejected"
  | "revoked"
  | "expired";
export type RuntimeState = "unknown" | "running" | "stop_pending" | "stopped";
export type Session = {
  id: string;
  agentId: string;
  deviceId: string;
  fingerprint: string;
  workspace: string;
  state: SessionState;
  runtimeState: RuntimeState;
  outcomeAt?: UnixIso | null;
  createdAt: UnixIso;
  expiresAt: UnixIso;
};
export type RequestState =
  | "pending"
  | "approved"
  | "denied"
  | "revoked"
  | "expired"
  | "consumed"
  | "failed";
export type Params = Readonly<Record<string, string | number | boolean>>;
export type Resource = {
  id: string;
  deviceId: string;
  name: string;
  kind: "directory" | "command";
  sourcePath?: string;
  sandboxPath?: string;
  action?: string;
  maxMode: "ro" | "rw" | "once";
  maxTtlSeconds: number;
  parameters?: Params;
  eligibleForAllow?: boolean;
  status?: "enabled" | "disabled";
};
export type DirectoryGrant = {
  id: string;
  agentId: string;
  deviceId: string;
  sessionId: string;
  resourceId: string;
  sourcePath: string | null;
  sandboxPath: string | null;
  mode: "ro" | "rw";
  state: RequestState;
  reason?: string;
  requestedAt: UnixIso;
  expiresAt: UnixIso;
  hostOutcome?: "mounted" | "removed" | null;
  outcomeAt?: UnixIso | null;
};
export type PrivilegeRequest = {
  id: string;
  agentId: string;
  deviceId: string;
  sessionId: string;
  resourceId: string;
  kind: "command";
  mode: "once";
  actionId: string;
  description: string;
  parameters: Params;
  reason: string;
  requestedAt: UnixIso;
  expiresAt: UnixIso;
  state: RequestState;
  revision?: number;
  verifiedAction: boolean;
  hostOutcome?: "completed" | "failed" | null;
  outcomeAt?: UnixIso | null;
};
export type PrivilegePolicy = {
  id: string;
  agentId: string;
  deviceId: string;
  resourceId: string;
  actionId: string;
  description: string;
  parameters: Params;
  decision: "deny" | "approve" | "allow";
  eligibleForAllow: boolean;
  maxTtlSeconds: number;
  revision?: number;
  status?: "enabled" | "disabled";
};
export type EligibleCommandResource = {
  id: string;
  deviceId: string;
  name: string;
  action: string;
  parameters?: Params;
  eligibleForAllow: boolean;
  verifiedAction: boolean;
  maxTtlSeconds: number;
};
export type AccessPolicy = {
  id: string;
  agentId: string;
  deviceId: string;
  resourceId: string | null;
  kind: "session" | "directory";
  mode: "shell" | "ro" | "rw";
  decision: "deny" | "approve" | "allow";
  maxTtlSeconds: number;
  status: "enabled" | "disabled";
};
export type WireList =
  | "devices"
  | "agents"
  | "sessions"
  | "requests"
  | "resources"
  | "policies"
  | "audit";
export type Audit = {
  id: string;
  kind: string;
  subject: string;
  detail: string;
  at: UnixIso;
  deviceId?: string | null;
  agentId?: string | null;
  sessionId?: string | null;
  resourceId?: string | null;
  mode?: string | null;
  action?: string | null;
};
export type PairingState = { configured: boolean };
export type Snapshot = {
  devices: readonly Device[];
  agents: readonly Agent[];
  sessions: readonly Session[];
  directoryGrants: readonly DirectoryGrant[];
  privilegeRequests: readonly PrivilegeRequest[];
  privilegePolicies: readonly PrivilegePolicy[];
  resources: readonly Resource[];
  accessPolicies: readonly AccessPolicy[];
  audit: readonly Audit[];
  more?: readonly WireList[];
};
export type Intent =
  | {
      kind: "trust";
      subject: "device" | "agent";
      id: string;
      decision: "approve" | "reject" | "revoke";
    }
  | { kind: "agent_add"; name: string; publicKey: string }
  | {
      kind: "session_decision";
      id: string;
      decision: "approve" | "reject" | "revoke";
    }
  | {
      kind: "directory_decision";
      id: string;
      decision: "approve" | "reject" | "revoke";
    }
  | {
      kind: "privilege_decision";
      id: string;
      decision: "approve" | "reject" | "revoke";
    }
  | {
      kind: "policy_add";
      agentId: string;
      deviceId: string;
      resourceId: string;
      decision: "deny" | "approve" | "allow";
      maxTtlSeconds: number;
    }
  | { kind: "policy_delete"; id: string }
  | {
      kind: "resource_add";
      resourceKind: "directory";
      deviceId: string;
      name: string;
      sourcePath: string;
      maxMode: "ro" | "rw";
      maxTtlSeconds: number;
    }
  | {
      kind: "resource_add";
      resourceKind: "command";
      deviceId: string;
      name: string;
      action: "fixture-stat";
      maxMode: "once";
      maxTtlSeconds: number;
    }
  | {
      kind: "access_policy_add";
      agentId: string;
      deviceId: string;
      resourceId: string | null;
      scope: "session" | "directory";
      mode: "shell" | "ro" | "rw";
      decision: "deny" | "approve" | "allow";
      maxTtlSeconds: number;
    }
  | { kind: "access_policy_delete"; id: string }
  | { kind: "resource_delete"; id: string };
export type LoginStatus = { configured: boolean; authenticated: boolean };
export type ListKind = keyof Snapshot;
export interface GatewaySource {
  // The explicit fixture marker never qualifies an action as authorized.
  readonly fixture: boolean;
  authStatus(): Promise<LoginStatus>;
  login(password: string): Promise<void>;
  logout(): Promise<void>;
  snapshot(): Promise<Snapshot>;
  loadMore?(kind: WireList): Promise<Snapshot>;
  perform(intent: Intent): Promise<void>;
  pairing(): Promise<PairingState>;
  changePairing(
    body: { matchingCode: string } | { generate: true },
  ): Promise<{ configured: boolean; matchingCode?: string }>;
  notifications(path: string, payload?: unknown): Promise<any>;
}
export const emptySnapshot: Snapshot = {
  devices: [],
  agents: [],
  sessions: [],
  directoryGrants: [],
  privilegeRequests: [],
  privilegePolicies: [],
  resources: [],
  accessPolicies: [],
  audit: [],
};
export const humanTime = (iso: UnixIso | null | undefined) => {
  const d = new Date(iso || "");
  return Number.isFinite(d.getTime())
    ? d.toLocaleString("zh-CN", { hour12: false })
    : "未知";
};
export function hasLiveExpiry(iso: UnixIso, now = Date.now()): boolean {
  const time = Date.parse(iso);
  return Number.isFinite(time) && time > now;
}
export const remaining = (iso: UnixIso, now = Date.now()) => {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "未知";
  const seconds = Math.max(0, Math.ceil((time - now) / 1000));
  if (!seconds) return "已到期";
  return seconds >= 3600
    ? `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
    : seconds >= 60
      ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
      : `${seconds} 秒`;
};
