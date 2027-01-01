// The owner chooses ADMIN_PASSWORD in the Worker dashboard, not in GitHub.
// No registration or bootstrap endpoint exists. Only successful login can
// create the private, random server keys; none of these keys go to clients.
const E = new TextEncoder();
const TTL = 43200; // absolute twelve hours; no idle extension
const WINDOW = 900; // per-source, fixed window beginning at first attempt
const MAX_ATTEMPTS = 5;
const tokenRE = /^[A-Za-z0-9_-]{43}$/;
const b64u = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const digest = async (s) =>
  b64u(await crypto.subtle.digest("SHA-256", E.encode(s)));
function equal(x, y) {
  if (typeof x !== "string" || typeof y !== "string" || x.length !== y.length)
    return false;
  const a = E.encode(x),
    b = E.encode(y);
  if (a.length !== b.length) return false;
  if (typeof crypto.subtle.timingSafeEqual === "function")
    return crypto.subtle.timingSafeEqual(a, b);
  let c = 0;
  for (let i = 0; i < a.length; i++) c |= a[i] ^ b[i];
  return c === 0;
}
async function mac(key, message) {
  const k = await crypto.subtle.importKey(
    "raw",
    E.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64u(await crypto.subtle.sign("HMAC", k, E.encode(message)));
}
const validPassword = (s) =>
  typeof s === "string" &&
  s.length >= 16 &&
  s.length <= 128 &&
  E.encode(s).length <= 256;
export const adminConfigured = (env) => validPassword(env.ADMIN_PASSWORD);
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
const one = (db, sql, ...args) => query(db, sql, ...args).first();
function fail(code, msg = "request rejected") {
  throw Object.assign(new Error(msg), { code });
}
function originCheck(req, origin) {
  if (req.headers.get("Origin") !== origin)
    fail(403, "same-origin request required");
}
function cookieToken(req) {
  const found = (req.headers.get("Cookie") || "")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.startsWith("__Host-aag="));
  if (found.length !== 1) return "";
  const token = found[0].slice("__Host-aag=".length);
  return tokenRE.test(token) ? token : "";
}
const csrfFor = (t) => digest("aag/csrf/1\0" + t);
function setCookie(resp, token) {
  resp.headers.set(
    "Set-Cookie",
    "__Host-aag=" +
      token +
      "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
      (token ? TTL : 0),
  );
  return resp;
}
async function keys(db) {
  const row = await one(
    db,
    "SELECT challenge_key,session_key FROM server_keys WHERE id=1",
  );
  if (
    row &&
    (!tokenRE.test(row.challenge_key) ||
      !tokenRE.test(row.session_key) ||
      row.challenge_key === row.session_key)
  )
    fail(503, "server key configuration invalid");
  return row;
}
export async function challengeKey(db) {
  const row = await keys(db);
  if (!row) fail(503, "authorization center awaits owner login");
  return row.challenge_key;
}
const generation = (row, env) =>
  mac(row.session_key, "aag/owner-generation/1\0" + env.ADMIN_PASSWORD);
async function session(req, env, db) {
  if (!adminConfigured(env)) return null;
  const token = cookieToken(req);
  if (!token) return null;
  const hash = await digest(token),
    k = await keys(db);
  if (!k) return null;
  const current = await generation(k, env);
  const row = await one(
    db,
    "SELECT generation FROM owner_sessions WHERE token_hash=? AND expires>unixepoch()",
    hash,
  );
  if (!row) return null;
  if (!equal(row.generation, current)) {
    // Revoke an observed stale session permanently, even if the owner later
    // restores the previous password. Password-derived tags never go to clients.
    await query(
      db,
      "DELETE FROM owner_sessions WHERE token_hash=? AND generation=?",
      hash,
      row.generation,
    ).run();
    return null;
  }
  return { hash, csrf: await csrfFor(token) };
}
export async function requireOwner(req, env, db, origin, write = false) {
  const s = await session(req, env, db);
  if (!s) fail(401, "owner login required");
  if (write) {
    originCheck(req, origin);
    if (!equal(req.headers.get("X-AAG-CSRF"), s.csrf))
      fail(403, "CSRF verification failed");
  }
  return s;
}
// Cloudflare sets CF-Connecting-IP at the public edge. Never trust user
// supplied X-Forwarded-For/X-Real-IP. Absent/malformed sources share a bucket.
// Group IPv6 by /64 to stop trivial evasion by changing the interface suffix.
export function sourceIP(req) {
  const raw = req.headers.get("CF-Connecting-IP") || "";
  if (!raw || raw.length > 64 || !/^[0-9A-Fa-f:.]+$/.test(raw))
    return "unknown";
  if (!raw.includes(":")) {
    const octets = raw.split(".");
    if (
      octets.length !== 4 ||
      octets.some((x) => !/^(0|[1-9][0-9]{0,2})$/.test(x) || Number(x) > 255)
    )
      return "unknown";
    return "v4:" + octets.join(".");
  }
  try {
    // URL parsing canonicalizes legal IPv6 spelling, including embedded IPv4.
    const text = new URL("http://[" + raw + "]").hostname.slice(1, -1);
    const halves = text.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const groups =
      halves.length === 2
        ? [
            ...left,
            ...Array(8 - left.length - right.length).fill("0"),
            ...right,
          ]
        : left;
    if (groups.length !== 8 || groups.some((x) => !/^[0-9a-f]{1,4}$/.test(x)))
      return "unknown";
    const values = groups.map((x) => parseInt(x, 16));
    // IPv4 mapped addresses are the same source as their dotted quad.
    if (values.slice(0, 5).every((v) => v === 0) && values[5] === 0xffff)
      return (
        "v4:" +
        [values[6] >> 8, values[6] & 255, values[7] >> 8, values[7] & 255].join(
          ".",
        )
      );
    return (
      "v6-64:" +
      values
        .slice(0, 4)
        .map((v) => v.toString(16))
        .join(":")
    );
  } catch {
    return "unknown";
  }
}
async function limit(req, db, key) {
  // Reserve before checking password. The primary-consistent D1 upsert is
  // atomic, so parallel requests cannot all read the same remaining quota.
  // After successful authentication the source bucket is reset in the same
  // transaction as the session issuance. A denied retry never extends expiry.
  const msg = "aag/owner-rate/2\0" + sourceIP(req);
  const source = key ? await mac(key, msg) : await digest(msg);
  const bucket = "login:v2:source:" + source;
  const sql = `INSERT INTO owner_attempts(bucket,started,count) VALUES(?,unixepoch(),1)
 ON CONFLICT(bucket) DO UPDATE SET
 started=CASE WHEN started<=unixepoch()-? THEN unixepoch() ELSE started END,
 count=CASE WHEN started<=unixepoch()-? THEN 1 ELSE count+1 END
 WHERE count<? OR started<=unixepoch()-? RETURNING started,count`;
  const slot = await one(db, sql, bucket, WINDOW, WINDOW, MAX_ATTEMPTS, WINDOW);
  if (!slot) {
    const row = await one(
      db,
      "SELECT max(1, started+?-unixepoch()) AS remaining FROM owner_attempts WHERE bucket=?",
      WINDOW,
      bucket,
    );
    const remaining = Math.min(WINDOW, Math.max(1, row?.remaining ?? 1));
    throw Object.assign(new Error("too many attempts; try again later"), {
      code: 429,
      retryAfter: remaining,
    });
  }
  // No site-wide login lock: one source cannot exhaust another owner's quota.
  // Old short-lived buckets, including obsolete v1 rows, are pruned on use.
  await query(
    db,
    "DELETE FROM owner_attempts WHERE started<=unixepoch()-?",
    WINDOW * 2,
  ).run();
  return { bucket, count: slot.count };
}
async function recordAuthFailure(db, slot) {
  // At most one anonymized failure and one lockout warning per window across
  // all sources. A flood cannot insert an unbounded volume of audit events,
  // nor does the audit marker limit unrelated logins.
  if (slot.count !== 1 && slot.count !== MAX_ATTEMPTS) return;
  const detail = slot.count === 1 ? "login-failed" : "login-throttled";
  const marker = "login:v2:audit:" + detail;
  await db.batch([
    query(
      db,
      `INSERT INTO events(at,kind,subject,detail) SELECT unixepoch(),'owner','owner',?
       WHERE NOT EXISTS(SELECT 1 FROM owner_attempts WHERE bucket=? AND started>unixepoch()-?)`,
      detail,
      marker,
      WINDOW,
    ),
    query(
      db,
      `INSERT INTO owner_attempts(bucket,started,count) VALUES(?,unixepoch(),1)
       ON CONFLICT(bucket) DO UPDATE SET started=unixepoch(),count=1
       WHERE started<=unixepoch()-?`,
      marker,
      WINDOW,
    ),
  ]);
}
async function issue(req, env, db, send, row, slot) {
  const token = rand(),
    hash = await digest(token),
    gen = await generation(row, env);
  const prev = cookieToken(req);
  const ops = [
    query(db, "DELETE FROM owner_attempts WHERE bucket=?", slot.bucket),
    query(
      db,
      "DELETE FROM owner_sessions WHERE expires<=unixepoch() OR generation<>?",
      gen,
    ),
    query(
      db,
      "INSERT INTO owner_sessions(token_hash,generation,created,expires) VALUES(?,?,unixepoch(),unixepoch()+?)",
      hash,
      gen,
      TTL,
    ),
    db.prepare(
      "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'owner','owner','login')",
    ),
  ];
  if (prev)
    ops.unshift(
      query(
        db,
        "DELETE FROM owner_sessions WHERE token_hash=?",
        await digest(prev),
      ),
    );
  await db.batch(ops);
  return setCookie(send({ ok: true, csrf: await csrfFor(token) }), token);
}
export async function authRoute(req, env, db, path, origin, { send, body }) {
  if (path === "/auth/status" && req.method === "GET") {
    const configured = adminConfigured(env);
    const s = configured ? await session(req, env, db) : null;
    return send({
      configured,
      authenticated: !!s,
      ...(s ? { csrf: s.csrf } : {}),
    });
  }
  if (!["/auth/login", "/auth/logout", "/auth/logout-all"].includes(path))
    fail(404);
  if (req.method !== "POST") fail(405);
  originCheck(req, origin);
  if (path === "/auth/login") {
    if (!adminConfigured(env))
      fail(
        503,
        "ADMIN_PASSWORD is missing or does not meet password requirements",
      );
    const prior = await keys(db);
    const slot = await limit(req, db, prior?.session_key);
    const b = await body(req);
    if (
      !validPassword(b.password) ||
      !equal(await digest(b.password), await digest(env.ADMIN_PASSWORD))
    ) {
      await recordAuthFailure(db, slot);
      fail(401, "invalid credentials");
    }
    // First successful login creates both distinct random keys in one SQL
    // statement. Concurrent successful logins use the same committed keys.
    if (!prior)
      await query(
        db,
        "INSERT OR IGNORE INTO server_keys(id,challenge_key,session_key,created) VALUES(1,?,?,unixepoch())",
        rand(),
        rand(),
      ).run();
    const row = await keys(db);
    if (!row) fail(503, "authorization center unavailable");
    return issue(req, env, db, send, row, slot);
  }
  const s = await requireOwner(req, env, db, origin, true);
  const all = path === "/auth/logout-all";
  await db.batch([
    all
      ? db.prepare("DELETE FROM owner_sessions")
      : query(db, "DELETE FROM owner_sessions WHERE token_hash=?", s.hash),
    query(
      db,
      "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'owner','owner',?)",
      all ? "logout-all" : "logout",
    ),
  ]);
  return setCookie(send({ ok: true }), "");
}
