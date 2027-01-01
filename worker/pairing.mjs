// Device trust is distinct from a grant to execute an operation. An anonymous
// machine may propose itself; only an authenticated owner's explicit decision
// enables a proof-bound claim. Neither proof nor bearer is stored in D1.
import { challengeKey, sourceIP } from "./auth.mjs";
import { pendingDeviceLimit } from "./limits.mjs";
const E = new TextEncoder();
const ID = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z][a-z0-9-]{0,47}$/;
const PROOF = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const TTL = 600;
const WINDOW = 900;
const SOURCE_LIMIT = 5;
const GLOBAL_LIMIT = 20;
const GLOBAL = "registration-global";
const q = (db, sql, ...args) => db.prepare(sql).bind(...args);
const first = (db, sql, ...args) => q(db, sql, ...args).first();
const fail = (code, message = "registration not available") => {
  throw Object.assign(new Error(message), { code });
};
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const sha = async (value) =>
  hex(await crypto.subtle.digest("SHA-256", E.encode(value)));
const url64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const random = () => url64(crypto.getRandomValues(new Uint8Array(24)));
const fingerprint = (origin, proof) =>
  sha("aag/device-pair/1\0" + origin + "\0" + proof);
const keyForPairing = async (db) =>
  crypto.subtle.importKey(
    "raw",
    E.encode(await challengeKey(db)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
const mac = async (key, text) =>
  url64(await crypto.subtle.sign("HMAC", key, E.encode(text)));
function invalid(v, regex) {
  return typeof v !== "string" || !regex.test(v) || v.trim() !== v;
}
function validCode(code) {
  return (
    typeof code === "string" &&
    Array.from(code).length >= 16 &&
    Array.from(code).length <= 128 &&
    E.encode(code).length <= 256 &&
    code.trim() === code &&
    !/[\x00-\x1f\x7f]/.test(code)
  );
}
const codeMessage = (salt, code) =>
  JSON.stringify(["aag/pair-code/1", salt, code]);
const decodeVerifier = (value) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
const now = () => Math.floor(Date.now() / 1000);
function proofIssued(proof) {
  const raw = decodeVerifier(proof);
  const issued = new DataView(
    raw.buffer,
    raw.byteOffset,
    raw.byteLength,
  ).getBigUint64(0, false);
  return issued <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(issued) : 0;
}
const staleProposal = (id, device, proof) => ({
  id,
  device,
  state: "expired",
  expires: proofIssued(proof) + TTL,
});
const tombById = (db, id, origin) =>
  first(
    db,
    "SELECT id,device,until FROM pair_tombstones WHERE id=? AND origin=?",
    id,
    origin,
  );
const revokedView = (tomb) => ({
  id: tomb.id,
  device: tomb.device,
  state: "revoked",
  expires: tomb.until,
});
function presented(row) {
  const expires = row.until;
  const state =
    expires <= now() &&
    ["pending", "approved", "registered"].includes(row.state)
      ? "expired"
      : row.state;
  return { id: row.id, device: row.device, state, expires };
}
const rowById = (db, id, origin) =>
  first(
    db,
    "SELECT id,origin,generation,instance,device,os,arch,state,created,until FROM device_pairs WHERE id=? AND origin=?",
    id,
    origin,
  );
export const pairSelectSQL = `SELECT id,device,os,arch,
 CASE WHEN state IN ('pending','approved') AND until<=unixepoch() THEN 'expired' ELSE state END AS state,
 created,until FROM device_pairs`;
export const pairStateSQL =
  pairSelectSQL +
  `
 ORDER BY CASE WHEN state IN ('pending','approved') AND until>unixepoch() THEN 0 ELSE 1 END,created DESC,rowid DESC LIMIT 100 OFFSET ?`;

export const pairSettingsSQL =
  "SELECT enabled,updated FROM pair_join_config WHERE id=1";

// The reservation counters are atomically updated before checking the reusable
// code; even an incorrect code spends an attempt. Each invocation uses its own
// unguessable server nonce, so earlier quota use cannot authorize a later one.
// The global cap affects NEW pairing only, not owner login or existing devices.
async function reserve(db, req, key) {
  const bucket =
    "source:" + (await mac(key, "aag/pair-source/1\0" + sourceIP(req)));
  const nonce = random();
  const [s, g] = await db.batch([
    q(
      db,
      `INSERT INTO pair_limits(bucket,started,count,last)
     SELECT ?,unixepoch(),1,? WHERE NOT EXISTS(
       SELECT 1 FROM pair_limits WHERE bucket=? AND count>=? AND started>unixepoch()-?)
     ON CONFLICT(bucket) DO UPDATE SET
       started=CASE WHEN started<=unixepoch()-? THEN unixepoch() ELSE started END,
       count=CASE WHEN started<=unixepoch()-? THEN 1 ELSE count+1 END,
       last=excluded.last
     WHERE count<? OR started<=unixepoch()-?`,
      bucket,
      nonce,
      GLOBAL,
      GLOBAL_LIMIT,
      WINDOW,
      WINDOW,
      WINDOW,
      SOURCE_LIMIT,
      WINDOW,
    ),
    q(
      db,
      `INSERT INTO pair_limits(bucket,started,count,last)
     SELECT ?,unixepoch(),1,? WHERE EXISTS(SELECT 1 FROM pair_limits WHERE bucket=? AND last=?)
     ON CONFLICT(bucket) DO UPDATE SET
       started=CASE WHEN started<=unixepoch()-? THEN unixepoch() ELSE started END,
       count=CASE WHEN started<=unixepoch()-? THEN 1 ELSE count+1 END,
       last=excluded.last
     WHERE count<? OR started<=unixepoch()-?`,
      GLOBAL,
      nonce,
      bucket,
      nonce,
      WINDOW,
      WINDOW,
      GLOBAL_LIMIT,
      WINDOW,
    ),
    // Global reservation is capped before any per-source row can be created.
    // Prune old limiter rows only on an admitted attempt, even for a bad code.
    q(
      db,
      `DELETE FROM pair_limits WHERE bucket IN
      (SELECT bucket FROM pair_limits WHERE started<=unixepoch()-? LIMIT 100)
      AND EXISTS(SELECT 1 FROM pair_limits WHERE bucket=? AND last=?)`,
      WINDOW * 2,
      GLOBAL,
      nonce,
    ),
  ]);
  if (!s.meta.changes || !g.meta.changes) {
    const delay = await first(
      db,
      `SELECT max(started+?-unixepoch()) AS remaining FROM pair_limits
      WHERE (bucket=? AND count>=?) OR (bucket=? AND count>=?)`,
      WINDOW,
      bucket,
      SOURCE_LIMIT,
      GLOBAL,
      GLOBAL_LIMIT,
    );
    throw Object.assign(
      new Error("registration rate limited; try again later"),
      {
        code: 429,
        retryAfter: Math.min(WINDOW, Math.max(1, delay?.remaining ?? 1)),
      },
    );
  }
}

// Only currently unapproved pending proposals count toward this rolling cap.
// Record a small, short-lived tombstone and remove exact oldest rows in one
// transaction. The proof embeds its issue time; once this tombstone expires
// the same old fingerprint cannot be submitted as a new proposal.
export function fifoStatements(db, limit) {
  return [
    q(
      db,
      `INSERT OR IGNORE INTO pair_tombstones(id,origin,device,until)
      SELECT id,origin,device,unixepoch()+? FROM device_pairs
      WHERE state='pending' AND until>unixepoch()
      ORDER BY created ASC,rowid ASC LIMIT (
        SELECT max(0,count(*)-?) FROM device_pairs WHERE state='pending' AND until>unixepoch())`,
      TTL + 60,
      limit,
    ),
    q(
      db,
      `DELETE FROM device_pairs WHERE state='pending'
      AND id IN (SELECT id FROM pair_tombstones)`,
    ),
  ];
}

export async function pairSettings(db, b, send) {
  if (
    typeof b.enabled !== "boolean" ||
    (b.enabled ? !validCode(b.code) : b.code !== undefined)
  )
    fail(400, "invalid pairing settings");
  const salt = b.enabled ? random() : null;
  const verifier = b.enabled
    ? await mac(await keyForPairing(db), codeMessage(salt, b.code))
    : null;
  const generation = random();
  // Settings rotation and revocation of old unclaimed proposals are atomic.
  // Already-registered devices and their separate operation grants stay intact.
  await db.batch([
    q(
      db,
      `INSERT INTO pair_join_config(id,enabled,salt,verifier,generation,updated)
      VALUES(1,?,?,?,?,unixepoch())
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,salt=excluded.salt,verifier=excluded.verifier,
      generation=excluded.generation,updated=excluded.updated`,
      +b.enabled,
      salt,
      verifier,
      generation,
    ),
    q(
      db,
      "UPDATE device_pairs SET state='revoked' WHERE state IN ('pending','approved') AND until>unixepoch()",
    ),
    q(
      db,
      "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'owner','owner',?)",
      b.enabled ? "pairing-code-set" : "pairing-disabled",
    ),
  ]);
  const settings = await first(db, pairSettingsSQL);
  return send({ enabled: !!settings.enabled, updated: settings.updated });
}

export async function pairRequest(db, req, env, origin, b, send, onPending) {
  if (
    invalid(b.device, SLUG) ||
    invalid(b.proof, PROOF) ||
    b.os !== "linux" ||
    !["amd64", "arm64"].includes(b.arch)
  )
    fail(400, "invalid registration request");
  const id = await fingerprint(origin, b.proof);
  const existing = await rowById(db, id, origin);
  if (existing) {
    if (
      existing.device !== b.device ||
      existing.os !== b.os ||
      existing.arch !== b.arch
    )
      fail(409);
    return send(presented(existing));
  }
  const tomb = await tombById(db, id, origin);
  if (tomb) {
    if (tomb.device !== b.device) fail(409);
    return send(revokedView(tomb));
  }
  const issued = proofIssued(b.proof);
  if (issued > now() + 60)
    fail(400, "device clock outside registration window");
  if (!issued || issued < now() - TTL)
    return send(staleProposal(id, b.device, b.proof));
  // Disabled/unconfigured pairing accepts no proposals at all. Neither this
  // endpoint nor a supplied code can create an owner or an active device.
  const config = await first(
    db,
    "SELECT enabled,salt,verifier,generation FROM pair_join_config WHERE id=1",
  );
  if (!config?.enabled) fail(403);
  const key = await keyForPairing(db);
  await reserve(db, req, key);
  if (
    !validCode(b.code) ||
    invalid(config.verifier, PROOF) ||
    !(await crypto.subtle.verify(
      "HMAC",
      key,
      decodeVerifier(config.verifier),
      E.encode(codeMessage(config.salt, b.code)),
    ))
  )
    fail(403);

  const [created] = await db.batch([
    q(
      db,
      `INSERT OR IGNORE INTO device_pairs(id,origin,generation,instance,device,os,arch,state,created,until)
     SELECT ?,?,?,?,?,?,?,CASE WHEN EXISTS(SELECT 1 FROM devices WHERE id=?) THEN 'conflict' ELSE 'pending' END,
            unixepoch(),unixepoch()+?
     WHERE EXISTS(SELECT 1 FROM pair_join_config WHERE id=1 AND enabled=1 AND generation=?)
     AND NOT EXISTS(SELECT 1 FROM pair_tombstones WHERE id=?)`,
      id,
      origin,
      config.generation,
      random(),
      b.device,
      b.os,
      b.arch,
      b.device,
      TTL,
      config.generation,
      id,
    ),
    ...fifoStatements(db, pendingDeviceLimit(env)),
  ]);
  const row = await rowById(db, id, origin);
  // If rotation raced verification, generation equality prevents inserting
  // with the obsolete code. Existing authenticated proofs stay idempotent.
  if (!row) {
    const evicted = await tombById(db, id, origin);
    if (evicted) return send(revokedView(evicted));
    const latest = await first(
      db,
      "SELECT enabled,generation FROM pair_join_config WHERE id=1",
    );
    if (!latest?.enabled || latest.generation !== config.generation) fail(403);
    fail(429, "registration rate limited; try again later");
  }
  if (row.device !== b.device || row.os !== b.os || row.arch !== b.arch)
    fail(409);
  if (created.meta.changes && row.state === "pending" && onPending)
    onPending(id);
  return send(
    presented(row),
    created.meta.changes && row.state === "pending" ? 201 : 200,
  );
}

export async function pairDecision(db, b, send) {
  if (invalid(b.id, ID) || !["allow", "deny", "revoke"].includes(b.decision))
    fail(400, "invalid registration decision");
  const allow = b.decision === "allow";
  const from = b.decision === "revoke" ? "approved" : "pending";
  const next = allow
    ? "approved"
    : b.decision === "deny"
      ? "denied"
      : "revoked";
  const result = await q(
    db,
    `UPDATE device_pairs AS p SET state=?,until=CASE WHEN ? THEN unixepoch()+? ELSE until END
    WHERE id=? AND state=? AND until>unixepoch()
    AND (?!='approved' OR (
      EXISTS(SELECT 1 FROM pair_join_config WHERE id=1 AND enabled=1 AND generation=p.generation)
      AND NOT EXISTS(SELECT 1 FROM devices WHERE id=p.device)
      AND NOT EXISTS(SELECT 1 FROM device_pairs other WHERE other.device=p.device AND other.id!=p.id AND other.state='approved' AND other.until>unixepoch())
    ))`,
    next,
    +allow,
    TTL,
    b.id,
    from,
    next,
  ).run();
  if (!result.meta.changes) fail(409, "registration no longer eligible");
  return send({ ok: true });
}

export async function pairPoll(db, origin, b, send) {
  if (
    invalid(b.id, ID) ||
    invalid(b.proof, PROOF) ||
    (await fingerprint(origin, b.proof)) !== b.id
  )
    fail(403);
  let row = await rowById(db, b.id, origin);
  if (!row) {
    const tomb = await tombById(db, b.id, origin);
    if (tomb) return send(revokedView(tomb));
    fail(404);
  }
  let view = presented(row);
  if (!["approved", "registered"].includes(view.state)) return send(view);
  // A separate device-scoped durable credential, derived by the Worker only
  // after approval. Store SHA256(credential), never the proof or credential.
  // Retrying the same authenticated receipt during the delivery window returns
  // exactly the same value; no additional credential is minted.
  const key = await keyForPairing(db);
  const credential = await mac(
    key,
    JSON.stringify([
      "aag/pair-credential/1",
      origin,
      row.id,
      row.instance,
      row.device,
      b.proof,
    ]),
  );
  const digest = await sha(credential);
  if (view.state === "approved") {
    await db.batch([
      q(
        db,
        `INSERT OR IGNORE INTO devices(id,cred_hash,enabled)
       SELECT device,?,1 FROM device_pairs WHERE id=? AND origin=? AND state='approved' AND until>unixepoch()`,
        digest,
        b.id,
        origin,
      ),
      q(
        db,
        `UPDATE device_pairs AS p SET state=CASE WHEN EXISTS(
        SELECT 1 FROM devices d WHERE d.id=p.device AND d.cred_hash=? AND d.enabled=1
       ) THEN 'registered' ELSE 'conflict' END
       WHERE id=? AND origin=? AND state='approved' AND until>unixepoch()`,
        digest,
        b.id,
        origin,
      ),
    ]);
    row = await rowById(db, b.id, origin);
    if (!row) fail(404);
    view = presented(row);
  }
  if (view.state !== "registered") return send(view);
  const active = await first(
    db,
    `SELECT 1 FROM devices d JOIN device_pairs p ON p.device=d.id
    WHERE d.id=? AND d.cred_hash=? AND d.enabled=1 AND p.id=? AND p.origin=? AND p.state='registered' AND p.until>unixepoch()`,
    row.device,
    digest,
    b.id,
    origin,
  );
  if (!active) return send({ ...view, state: "revoked" });
  return send({ ...view, credential });
}
