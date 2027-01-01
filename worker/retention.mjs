import { fifoStatements } from "./pairing.mjs";
import {
  pendingDeviceLimit,
  auditLogLimit,
  auditRetentionDays,
  pairRetentionHours,
  grantRetentionHours,
} from "./limits.mjs";
const q = (db, sql, ...args) => db.prepare(sql).bind(...args);
const BATCH = 250;
const AUDIT_BATCH = 500;
const INTERVAL = 900; // at most one request-driven maintenance run per 15 min
const MAX_AUDIT_BATCHES = 4;
export async function removeDisabledDevice(db, b, send) {
  if (
    typeof b.id !== "string" ||
    !/^[a-z][a-z0-9-]{0,47}$/.test(b.id) ||
    b.id.trim() !== b.id
  )
    throw Object.assign(new Error("invalid device"), { code: 400 });
  const id = b.id;
  // All statements use the same transaction, including the disabled check.
  // Root-status children are removed before their login parent. A formal
  // identity can only be removed by this explicit authenticated owner action.
  const disabled =
    "EXISTS(SELECT 1 FROM devices d WHERE d.id=? AND d.enabled=0)";
  const results = await db.batch([
    q(
      db,
      `DELETE FROM grants WHERE device=? AND action='root-status' AND state NOT IN ('pending','allowed') AND ${disabled}`,
      id,
      id,
    ),
    q(
      db,
      `DELETE FROM grants WHERE device=? AND action='login' AND state NOT IN ('pending','allowed') AND ${disabled}
       AND NOT EXISTS(SELECT 1 FROM grants child WHERE child.parent=grants.id)`,
      id,
      id,
    ),
    q(
      db,
      `UPDATE device_pairs SET state='revoked' WHERE device=? AND state IN ('pending','approved','registered')
       AND ${disabled} AND NOT EXISTS(SELECT 1 FROM grants WHERE device=?)`,
      id,
      id,
      id,
    ),
    q(
      db,
      `DELETE FROM devices WHERE id=? AND enabled=0 AND NOT EXISTS(SELECT 1 FROM grants WHERE device=?)`,
      id,
      id,
    ),
  ]);
  if (!results[3].meta.changes)
    throw Object.assign(
      new Error("disable device and revoke active grants first"),
      { code: 409 },
    );
  return send({ ok: true });
}

export async function runMaintenance(db, env, force = false) {
  const gate = await q(
    db,
    `INSERT INTO maintenance_gate(id,last) VALUES(1,unixepoch())
    ON CONFLICT(id) DO UPDATE SET last=unixepoch()
    WHERE ? OR last<=unixepoch()-? RETURNING last`,
    +force,
    INTERVAL,
  ).first();
  if (!gate) return false;
  const pairAge = pairRetentionHours(env) * 3600;
  const grantAge = grantRetentionHours(env) * 3600;
  await db.batch([
    ...fifoStatements(db, pendingDeviceLimit(env)),
    q(
      db,
      "DELETE FROM pair_tombstones WHERE id IN (SELECT id FROM pair_tombstones WHERE until<=unixepoch() LIMIT ?)",
      BATCH,
    ),
    q(
      db,
      "DELETE FROM device_pairs WHERE id IN (SELECT id FROM device_pairs WHERE until<=unixepoch()-? LIMIT ?)",
      pairAge,
      BATCH,
    ),
    q(
      db,
      "DELETE FROM pair_limits WHERE bucket IN (SELECT bucket FROM pair_limits WHERE started<=unixepoch()-1800 LIMIT ?)",
      BATCH,
    ),
    q(
      db,
      "DELETE FROM owner_attempts WHERE bucket IN (SELECT bucket FROM owner_attempts WHERE started<=unixepoch()-1800 LIMIT ?)",
      BATCH,
    ),
    q(
      db,
      "DELETE FROM owner_sessions WHERE token_hash IN (SELECT token_hash FROM owner_sessions WHERE expires<=unixepoch() LIMIT ?)",
      BATCH,
    ),
    // Old unclaimed legacy codes only; never auto-delete a registered device
    // or a disabled identity the owner explicitly wants to keep.
    q(
      db,
      `DELETE FROM devices WHERE id IN (SELECT id FROM devices
      WHERE cred_hash IS NULL AND enabled=1 AND enroll_until<=unixepoch()-?
      AND NOT EXISTS(SELECT 1 FROM grants WHERE device=devices.id) LIMIT ?)`,
      pairAge,
      BATCH,
    ),
    q(
      db,
      `UPDATE grants SET state='expired' WHERE id IN (SELECT id FROM grants
      WHERE state IN ('pending','allowed') AND until<=unixepoch() LIMIT ?)`,
      BATCH,
    ),
    q(
      db,
      `DELETE FROM grants WHERE id IN (SELECT id FROM grants
      WHERE action='root-status' AND state NOT IN ('pending','allowed') AND until<=unixepoch()-? LIMIT ?)`,
      grantAge,
      BATCH,
    ),
    q(
      db,
      `DELETE FROM grants WHERE id IN (SELECT id FROM grants g
      WHERE g.action='login' AND g.state NOT IN ('pending','allowed') AND g.until<=unixepoch()-?
      AND NOT EXISTS(SELECT 1 FROM grants child WHERE child.parent=g.id) LIMIT ?)`,
      grantAge,
      BATCH,
    ),
  ]);
  // Keep the newest N records *within* the last configured number of days.
  // Each delete is bounded and never deletes credentials or live grants.
  // A large backlog is rolled over multiple bounded runs, not a table wipe.
  const cutoff = auditRetentionDays(env) * 86400,
    offset = auditLogLimit(env) - 1;
  for (let i = 0; i < MAX_AUDIT_BATCHES; i++) {
    const r = await q(
      db,
      `DELETE FROM events WHERE seq IN (
      SELECT seq FROM events WHERE at<=unixepoch()-?
      OR seq<(SELECT seq FROM events WHERE at>unixepoch()-? ORDER BY seq DESC LIMIT 1 OFFSET ?)
      ORDER BY seq LIMIT ?)`,
      cutoff,
      cutoff,
      offset,
      AUDIT_BATCH,
    ).run();
    if (r.meta.changes < AUDIT_BATCH) break;
  }
  return true;
}
