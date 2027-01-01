import { validFocus } from "../shared/approval-links.mjs";
import {
  fifoStatements,
  pairDecision,
  pairPoll,
  pairRequest,
  pairSettings,
  pairSettingsSQL,
  pairStateSQL,
  pairSelectSQL,
} from "./pairing.mjs";
import { pendingDeviceLimit } from "./limits.mjs";
import { runMaintenance, removeDisabledDevice } from "./retention.mjs";
import {
  notificationSettings,
  changeNotification,
  notifyPending,
} from "./notifications.mjs";
import { publicGame } from "./game.mjs";
import { home, ui, css, brandLogo, favicon } from "./ui.mjs";
import {
  authRoute,
  requireOwner,
  challengeKey,
  adminConfigured,
} from "./auth.mjs";
const E = new TextEncoder(),
  D = new TextDecoder(),
  n = () => Math.floor(Date.now() / 1000);
const types = new Set(["login", "root-status"]),
  nameRE = /^[a-z][a-z0-9-]{0,47}$/;
const hash = async (s) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", E.encode(s))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))),
  url64 = (bytes) =>
    b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function unurl(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+$/.test(s)) fail(400);
  return dec(s.replaceAll("-", "+").replaceAll("_", "/"));
}
const random = (len = 32) => url64(crypto.getRandomValues(new Uint8Array(len)));
function fail(code, msg = "request rejected") {
  throw Object.assign(new Error(msg), { code });
}
function validName(s) {
  if (typeof s !== "string" || !nameRE.test(s)) fail(400, "invalid identifier");
  return s;
}
function action(s) {
  if (!types.has(s)) fail(400, "unsupported action");
  return s;
}
const security = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
// A public listener deliberately reveals no project or authentication metadata.
// The management location is a convenience/privacy setting, never a credential.
const DEFAULT_ADMIN_PATH = "/console";
const reservedAdminPaths = new Set(["/api", "/auth", "/admin", "/ui"]);
const devicePaths = new Set([
  "/api/pair/request",
  "/api/pair/poll",
  "/api/challenge",
  "/api/request",
  "/api/lookup",
  "/api/consume",
  "/api/result",
]);
const authPaths = new Set([
  "/auth/status",
  "/auth/login",
  "/auth/logout",
  "/auth/logout-all",
]);
const managementPaths = new Set([
  "/admin/notifications",
  "/admin/focus",
  "/admin/state",
  "/admin/agent",
  "/admin/enable",
  "/admin/decision",
  "/admin/pair-decision",
  "/admin/pair-settings",
  "/admin/device-remove",
]);
function adminPath(env) {
  if (env.ADMIN_PATH === undefined) return DEFAULT_ADMIN_PATH;
  const value = env.ADMIN_PATH;
  // Single ASCII path segment; no decoding, trimming, or fallback if invalid.
  // An invalid custom setting never reopens the default URL.
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !/^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value) ||
    reservedAdminPaths.has(value.toLowerCase())
  )
    return null;
  return value;
}
const send = (v, status = 200) =>
  new Response(v == null ? null : JSON.stringify(v), {
    status,
    headers: { ...security, "Content-Type": "application/json; charset=utf-8" },
  });
const str = (s, type) =>
  new Response(s, { headers: { ...security, "Content-Type": type } });
const bearer = (r) => {
  const m = /^Bearer ([^\s]{1,256})$/.exec(
    r.headers.get("Authorization") || "",
  );
  return m ? m[1] : "";
};
function valueKey(wire) {
  if (typeof wire !== "string" || wire.length !== 68)
    fail(400, "expected an Ed25519 key");
  let buf;
  try {
    buf = dec(wire);
  } catch {
    fail(400);
  }
  if (
    buf.length !== 51 ||
    b64(buf) !== wire ||
    b64(buf.slice(0, 19)) !== "AAAAC3NzaC1lZDI1NTE5AAAAIA=="
  )
    fail(400, "invalid SSH Ed25519 wire key");
  return buf.slice(19);
}
function eqSig(s) {
  if (typeof s !== "string" || !/^[+/0-9A-Za-z]{86}==$/.test(s))
    fail(400, "invalid signature");
  return dec(s);
}
async function macKey(db) {
  return crypto.subtle.importKey(
    "raw",
    E.encode(await challengeKey(db)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
async function mint(db, origin, a, d, k) {
  const exp = n() + 90;
  const p = url64(
    E.encode(JSON.stringify([1, origin, a, d, k, exp, random(16)])),
  );
  const sig = await crypto.subtle.sign("HMAC", await macKey(db), E.encode(p));
  const id = p + "." + url64(sig);
  return {
    id,
    exp,
    message: JSON.stringify(["aag/1", origin, id, a, d, k, exp]),
  };
}
async function parse(db, origin, id) {
  if (typeof id !== "string" || id.length > 1500) fail(400);
  const parts = id.split(".");
  if (
    parts.length !== 2 ||
    !(await crypto.subtle.verify(
      "HMAC",
      await macKey(db),
      unurl(parts[1]),
      E.encode(parts[0]),
    ))
  )
    fail(403);
  const [v, o, a, d, k, exp] = JSON.parse(D.decode(unurl(parts[0])));
  if (
    v !== 1 ||
    o !== origin ||
    !Number.isSafeInteger(exp) ||
    exp <= n() ||
    exp > n() + 90
  )
    fail(403, "challenge expired or invalid");
  return {
    a: validName(a),
    d: validName(d),
    k: action(k),
    msg: JSON.stringify(["aag/1", origin, id, a, d, k, exp]),
  };
}
async function body(req) {
  if (
    !req.headers
      .get("Content-Type")
      ?.toLowerCase()
      .startsWith("application/json")
  )
    fail(415);
  if (Number(req.headers.get("Content-Length")) > 4096) fail(413);
  const r = req.body?.getReader();
  if (!r) fail(400);
  let size = 0,
    chunks = [];
  while (true) {
    let { value, done } = await r.read();
    if (done) break;
    if ((size += value.length) > 4096) {
      await r.cancel();
      fail(413);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.length;
  }
  try {
    const b = JSON.parse(D.decode(all));
    if (!b || typeof b !== "object" || Array.isArray(b)) fail(400);
    return b;
  } catch {
    fail(400, "invalid JSON");
  }
}
function pageOffset(url, name) {
  const values = url.searchParams.getAll(name);
  if (!values.length) return 0;
  if (values.length !== 1 || !/^[1-9][0-9]{0,5}$/.test(values[0]))
    fail(400, "invalid page");
  return (Number(values[0]) - 1) * 100;
}
const login =
  "SELECT 1 FROM grants l WHERE l.action='login' AND l.agent=g.agent AND l.device=g.device AND l.state='allowed' AND l.until>unixepoch() AND l.id=g.parent";
const enabled =
  "EXISTS(SELECT 1 FROM agents a WHERE a.id=g.agent AND a.enabled=1) AND EXISTS(SELECT 1 FROM devices d WHERE d.id=g.device AND d.enabled=1 AND d.cred_hash IS NOT NULL)";
const grantSelectSQL = `SELECT g.id,g.agent,g.device,g.action,g.state,g.created,g.until,g.result,
 d.enabled AS device_enabled,d.cred_hash IS NOT NULL AS device_enrolled,a.enabled AS agent_enabled
 FROM grants g JOIN devices d ON d.id=g.device JOIN agents a ON a.id=g.agent`;

async function route(req, env, ctx) {
  const url = new URL(req.url),
    requestPath = url.pathname,
    origin = url.origin,
    m = req.method;
  const consolePath = adminPath(env);
  const localPath =
    consolePath &&
    (requestPath === consolePath || requestPath.startsWith(consolePath + "/"))
      ? requestPath.slice(consolePath.length)
      : null;
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    fail(403, "HTTPS required");
  if (req.headers.has("Origin") && req.headers.get("Origin") !== origin)
    fail(403, "cross-origin request");
  const game = publicGame(requestPath, m);
  if (game) return game;
  if (m === "GET" && (localPath === "" || localPath === "/")) {
    // css-render may create dynamic style elements only with this document's
    // fresh style nonce. No unsafe-inline or unsafe-eval, including scripts.
    const nonce = b64(crypto.getRandomValues(new Uint8Array(18)));
    return new Response(
      home
        .replaceAll("__AAG_ADMIN_PATH__", consolePath)
        .replace("__AAG_STYLE_NONCE__", nonce),
      {
        headers: {
          ...security,
          "Content-Security-Policy": security[
            "Content-Security-Policy"
          ].replace(
            "style-src 'self'",
            "style-src 'self' 'nonce-" + nonce + "'; img-src 'self'",
          ),
          "Content-Type": "text/html; charset=utf-8",
        },
      },
    );
  }
  if (m === "GET" && localPath === "/ui.js")
    return str(ui, "application/javascript; charset=utf-8");
  if (m === "GET" && localPath === "/ui.css")
    return str(css, "text/css; charset=utf-8");
  if (m === "GET" && localPath === "/logo.svg")
    return str(brandLogo, "image/svg+xml");
  if (m === "GET" && localPath === "/favicon.svg")
    return str(favicon, "image/svg+xml");
  const isOwnerRoute =
    localPath !== null &&
    (authPaths.has(localPath) || managementPaths.has(localPath));
  const isDeviceRoute = m === "POST" && devicePaths.has(requestPath);
  // Return the same generic response for unknown, old or disabled paths.
  // Do not even touch the database before rejecting unknown public requests.
  if (!isOwnerRoute && !isDeviceRoute) fail(404, "not found");
  const p = isOwnerRoute ? localPath : requestPath;
  // Use a primary-consistent D1 session per request. Revocation must not depend on a replica or cache.
  const db = env.DB.withSession ? env.DB.withSession("first-primary") : env.DB;
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const one = (sql, ...args) => q(sql, ...args).first();
  if (p.startsWith("/auth/"))
    return authRoute(req, env, db, p, origin, { send, body });
  if (p.startsWith("/admin/")) {
    await requireOwner(req, env, db, origin, m !== "GET");
    if (p === "/admin/notifications" && m === "GET")
      return send(await notificationSettings(db, env));
    if (m === "GET" && p === "/admin/focus") {
      const kind = url.searchParams.get("kind"),
        id = url.searchParams.get("id");
      if (url.searchParams.size !== 2 || !validFocus(kind, id))
        fail(400, "invalid focus");
      const sql =
        kind === "pair"
          ? pairSelectSQL +
            " WHERE id=? AND state='pending' AND until>unixepoch()"
          : grantSelectSQL +
            " WHERE g.id=? AND g.state='pending' AND g.until>unixepoch()";
      // Pure read, after owner authentication. A stale link never creates or
      // changes a request, and the ID is not a capability.
      return send({ record: (await one(sql, id)) || null });
    }
    if (m === "GET" && p === "/admin/state") {
      const cap = pendingDeviceLimit(env);
      const before = await one(
        "SELECT count(*) AS n FROM device_pairs WHERE state='pending' AND until>unixepoch()",
      );
      // A lowered runtime limit rolls only unapproved proposals, immediately
      // when the owner refreshes, and on every new valid registration.
      if (before.n > cap) await db.batch(fifoStatements(db, cap));
      // Keep the original API for older clients. The device-management view
      // requests enrolled identities only; hidden invitations must not use
      // their page slots or inflate the displayed count.
      const deviceFilter =
        url.searchParams.get("devices") === "enrolled"
          ? " WHERE cred_hash IS NOT NULL"
          : "";
      const pairView = url.searchParams.get("pairView");
      if (pairView !== null && !["pending", "trusted"].includes(pairView))
        fail(400, "invalid pair view");
      const pairWhere =
        pairView === "pending"
          ? " WHERE state='pending' AND until>unixepoch()"
          : pairView === "trusted"
            ? " WHERE state='approved' AND until>unixepoch()"
            : "";
      const pairQuery = pairView
        ? pairSelectSQL +
          pairWhere +
          " ORDER BY created DESC,rowid DESC LIMIT 100 OFFSET ?"
        : pairStateSQL;
      const [a, d, g, e, pairs, pairing, counts] = await db.batch([
        db.prepare("SELECT id,pub,enabled FROM agents ORDER BY id LIMIT 100"),
        q(
          `SELECT id,enabled,cred_hash IS NOT NULL AS enrolled FROM devices${deviceFilter} ORDER BY id LIMIT 100 OFFSET ?`,
          pageOffset(url, "devicePage"),
        ),
        db.prepare(
          grantSelectSQL + " ORDER BY g.created DESC,g.rowid DESC LIMIT 100",
        ),
        db.prepare(
          "SELECT seq,at,kind,subject,detail FROM events ORDER BY seq DESC LIMIT 100",
        ),
        q(pairQuery, pageOffset(url, "pairPage")),
        db.prepare(pairSettingsSQL),
        db.prepare(`SELECT (SELECT count(*) FROM devices${deviceFilter}) AS devices,
          (SELECT count(*) FROM device_pairs) AS pairs,
          (SELECT count(*) FROM device_pairs${pairWhere}) AS visiblePairs,
          (SELECT count(*) FROM device_pairs WHERE state='approved' AND until>unixepoch()) AS trustedPairs,
          (SELECT count(*) FROM device_pairs WHERE state='pending' AND until>unixepoch()) AS pendingPairs`),
      ]);
      const historicalPairs =
        pairView === "pending"
          ? (
              await db
                .prepare(
                  pairSelectSQL +
                    " WHERE state NOT IN ('pending','approved') OR until<=unixepoch() ORDER BY created DESC,rowid DESC LIMIT 100",
                )
                .all()
            ).results
          : [];
      ctx.waitUntil(runMaintenance(db, env).catch(() => {}));
      return send({
        historicalPairs,
        agents: a.results,
        devices: d.results,
        requests: g.results,
        audit: e.results,
        pairs: pairs.results,
        pairing: {
          enabled: !!pairing.results[0]?.enabled,
          updated: pairing.results[0]?.updated ?? null,
        },
        counts: counts.results[0],
        limits: { pendingDevices: cap },
        now: n(),
      });
    }
    if (m !== "POST") fail(405);
    const b = await body(req);
    if (p === "/admin/pair-decision") return pairDecision(db, b, send);
    if (p === "/admin/pair-settings") return pairSettings(db, b, send);
    if (p === "/admin/device-remove") return removeDisabledDevice(db, b, send);
    if (p === "/admin/notifications")
      return send(await changeNotification(db, env, b, consolePath));
    if (p === "/admin/agent") {
      const id = validName(b.id);
      const key = String(b.pub || "")
        .trim()
        .split(/\s+/);
      if (key.length < 2 || key[0] !== "ssh-ed25519") fail(400, "only Ed25519");
      valueKey(key[1]);
      const r = await q(
        "INSERT OR IGNORE INTO agents(id,pub) VALUES(?,?)",
        id,
        key[1],
      ).run();
      if (!r.meta.changes) fail(409, "duplicate identity or key");
      return send({ id }, 201);
    }
    if (p === "/admin/enable") {
      if (
        !["agent", "device"].includes(b.kind) ||
        typeof b.enabled !== "boolean"
      )
        fail(400);
      const table = b.kind === "agent" ? "agents" : "devices";
      const r = await q(
        "UPDATE " + table + " SET enabled=? WHERE id=?",
        +b.enabled,
        validName(b.id),
      ).run();
      if (!r.meta.changes) fail(404);
      return send({ ok: true });
    }
    if (p === "/admin/decision") {
      if (
        !["allow", "deny", "revoke"].includes(b.decision) ||
        !/^([a-f0-9]{64})$/.test(b.id)
      )
        fail(400);
      const allow = b.decision === "allow",
        from =
          b.decision === "revoke" ? "('allowed','pending')" : "('pending')";
      const s = allow
        ? "allowed"
        : b.decision === "deny"
          ? "denied"
          : "revoked";
      const r = await q(
        `UPDATE grants AS g SET state=?,until=CASE WHEN ?='allowed' THEN unixepoch()+CASE action WHEN 'login' THEN 300 ELSE 60 END ELSE until END WHERE id=? AND state IN ${from} AND (?!='allowed' OR (until>unixepoch() AND ${enabled} AND (action='login' OR EXISTS(${login}))))`,
        s,
        s,
        b.id,
        s,
      ).run();
      if (!r.meta.changes) fail(409, "not eligible");
      return send({ ok: true });
    }
    fail(404);
  }
  if (m !== "POST" || !p.startsWith("/api/")) fail(404);
  if (!adminConfigured(env)) fail(503, "authorization center locked");
  const b = await body(req);
  if (p === "/api/pair/request")
    return pairRequest(db, req, env, origin, b, send, (id) => {
      ctx.waitUntil(runMaintenance(db, env).catch(() => {}));
      ctx.waitUntil(
        notifyPending(db, env, consolePath, { kind: "pair", id }).catch(
          () => {},
        ),
      );
    });
  if (p === "/api/pair/poll") return pairPoll(db, origin, b, send);
  if (p === "/api/challenge")
    return send(
      await mint(
        db,
        origin,
        validName(b.agent),
        validName(b.device),
        action(b.action),
      ),
    );
  if (p === "/api/request") {
    const { a, d, k, msg } = await parse(db, origin, b.id);
    const sig = eqSig(b.signature);
    const row = await one(
      "SELECT a.pub FROM agents a,devices d WHERE a.id=? AND d.id=? AND a.enabled=1 AND d.enabled=1 AND d.cred_hash IS NOT NULL",
      a,
      d,
    );
    if (!row) fail(403);
    const pub = await crypto.subtle.importKey(
      "raw",
      valueKey(row.pub),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    if (!(await crypto.subtle.verify("Ed25519", pub, sig, E.encode(msg))))
      fail(403);
    const id = await hash(b.id);
    // Nothing from an unauthenticated SSH probe creates a grant/notification. Replays cannot revive a closed request.
    const r = await db.batch([
      q(
        "UPDATE grants SET state='expired' WHERE agent=? AND device=? AND action=? AND state='pending' AND until<=unixepoch()",
        a,
        d,
        k,
      ),
      q(
        `INSERT OR IGNORE INTO grants(id,agent,device,action,state,created,until,parent)
   SELECT ?,?,?,?,'pending',unixepoch(),unixepoch()+300,(SELECT id FROM grants WHERE agent=? AND device=? AND action='login' AND state='allowed' AND until>unixepoch() ORDER BY until DESC LIMIT 1)
   WHERE EXISTS(SELECT 1 FROM agents WHERE id=? AND enabled=1) AND EXISTS(SELECT 1 FROM devices WHERE id=? AND enabled=1 AND cred_hash IS NOT NULL)
   AND (?='login' OR EXISTS(SELECT 1 FROM grants WHERE agent=? AND device=? AND action='login' AND state='allowed' AND until>unixepoch()))
   AND NOT EXISTS(SELECT 1 FROM grants WHERE agent=? AND device=? AND action=? AND created>unixepoch()-15)`,
        id,
        a,
        d,
        k,
        a,
        d,
        a,
        d,
        k,
        a,
        d,
        a,
        d,
        k,
      ),
    ]);
    const ready = await one("SELECT id,state FROM grants WHERE id=?", id);
    if (!ready)
      fail(409, "already pending, rate limited, or login approval required");
    if (r[1].meta.changes) {
      ctx.waitUntil(runMaintenance(db, env).catch(() => {}));
      ctx.waitUntil(
        notifyPending(db, env, consolePath, { kind: "grant", id }).catch(
          () => {},
        ),
      );
    }
    return send(ready, r[1].meta.changes ? 201 : 200);
  }
  const d = validName(b.device),
    cred = bearer(req);
  if (!/^[A-Za-z0-9_-]{43}$/.test(cred)) fail(403);
  const digest = await hash(cred);
  const dev =
    "EXISTS(SELECT 1 FROM devices dev WHERE dev.id=g.device AND dev.cred_hash=? AND dev.enabled=1)";
  if (
    !(await one(
      "SELECT 1 FROM devices WHERE id=? AND enabled=1 AND cred_hash=?",
      d,
      digest,
    ))
  )
    fail(403);
  if (p === "/api/lookup") {
    valueKey(b.key);
    const lease = await one(
      `SELECT 1 FROM grants g JOIN agents a ON a.id=g.agent AND a.enabled=1 WHERE g.device=? AND g.action='login' AND g.state='allowed' AND g.until>unixepoch() AND a.pub=? AND ${dev} LIMIT 1`,
      d,
      b.key,
      digest,
    );
    return send({ allowed: !!lease });
  }
  if (p === "/api/consume") {
    if (b.action !== "root-status") fail(400);
    const row = await one(
      `UPDATE grants SET state='consumed' WHERE id=(SELECT g.id FROM grants g WHERE g.device=? AND g.action='root-status' AND g.state='allowed' AND g.until>unixepoch() AND ${enabled} AND ${dev} AND EXISTS(${login}) ORDER BY g.created LIMIT 1) AND state='allowed' RETURNING id`,
      d,
      digest,
    );
    return send(row, row ? 200 : 204);
  }
  if (p === "/api/result") {
    if (!/^[a-f0-9]{64}$/.test(b.id) || typeof b.success !== "boolean")
      fail(400);
    const r = await q(
      `UPDATE grants AS g SET result=? WHERE device=? AND id=? AND action='root-status' AND state='consumed' AND result IS NULL AND ${dev}`,
      b.success ? "ok" : "failed",
      d,
      b.id,
      digest,
    ).run();
    if (!r.meta.changes) fail(409);
    return send({ ok: true });
  }
  fail(404);
}
export default {
  async scheduled(_controller, env, ctx) {
    const db = env.DB.withSession
      ? env.DB.withSession("first-primary")
      : env.DB;
    ctx.waitUntil(runMaintenance(db, env, true));
  },
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (err) {
      const known =
        Number.isInteger(err.code) && err.code >= 400 && err.code <= 599;
      const resp = send(
        { error: known ? err.message : "service unavailable" },
        known ? err.code : 503,
      );
      if (
        known &&
        err.code === 429 &&
        Number.isInteger(err.retryAfter) &&
        err.retryAfter >= 1 &&
        err.retryAfter <= 900
      )
        resp.headers.set("Retry-After", String(err.retryAfter));
      return resp;
    }
  },
};
