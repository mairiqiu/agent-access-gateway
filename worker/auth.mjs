// The owner chooses ADMIN_PASSWORD in the Worker dashboard, not in GitHub.
// No registration or bootstrap endpoint exists. Only successful login can
// create the private, random server keys; none of these keys go to clients.
const E = new TextEncoder();
const TTL = 43200; // absolute twelve hours; no idle extension
const WINDOW = 300;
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
async function limit(req, db, key) {
  // Count global requests before per-source state. Until the first successful
  // login there is intentionally no stored key; source IDs are hashed then,
  // rather than derived from the password. No raw IP is stored.
  const sql = `INSERT INTO owner_attempts(bucket,started,count) VALUES(?,unixepoch(),1)
 ON CONFLICT(bucket) DO UPDATE SET
 started=CASE WHEN started<=unixepoch()-? THEN unixepoch() ELSE started END,
 count=CASE WHEN started<=unixepoch()-? THEN 1 ELSE count+1 END
 WHERE count<? OR started<=unixepoch()-? RETURNING count`;
  const take = async (bucket, max) =>
    one(db, sql, bucket, WINDOW, WINDOW, max, WINDOW);
  if (!(await take("login:global", 40)))
    fail(429, "too many attempts; try again in five minutes");
  const ip = (req.headers.get("CF-Connecting-IP") || "unknown").slice(0, 128),
    msg = "aag/owner-rate/1\0" + ip;
  const source = key ? await mac(key, msg) : await digest(msg);
  if (!(await take("login:source:" + source, 8)))
    fail(429, "too many attempts; try again in five minutes");
  await query(
    db,
    "DELETE FROM owner_attempts WHERE started<=unixepoch()-?",
    WINDOW * 2,
  ).run();
}
async function issue(req, env, db, send, row) {
  const token = rand(),
    hash = await digest(token),
    gen = await generation(row, env);
  const prev = cookieToken(req);
  const ops = [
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
    await limit(req, db, prior?.session_key);
    const b = await body(req);
    if (
      !validPassword(b.password) ||
      !equal(await digest(b.password), await digest(env.ADMIN_PASSWORD))
    )
      fail(401, "invalid password");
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
    return issue(req, env, db, send, row);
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
