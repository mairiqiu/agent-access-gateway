// Independent candidate entry point. Never route unrecognized requests to a privileged legacy API.
import { Hub } from "./core.mjs";
import { d1Store } from "./store.mjs";
import { issuer, check, bad, hash, isId } from "./protocol.mjs";
import {
  authRoute,
  requireOwner,
  sourceIP,
  challengeKey,
} from "../../worker/auth.mjs";
import {
  notifyPending,
  notificationSettings,
  changeNotification,
} from "../../worker/notifications.mjs";
import {
  pendingDeviceLimit,
  auditLogLimit,
  auditRetentionDays,
  pairRetentionHours,
} from "../../worker/limits.mjs";
import { approvalLink } from "../../shared/approval-links.mjs";
const json = (v, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
async function body(r) {
  check(
    (r.headers.get("Content-Type") || "").split(";")[0] === "application/json",
    415,
    "expected_json",
  );
  check(r.body);
  const reader = r.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    for (;;) {
      let { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 24576) {
        await reader.cancel();
        bad(413, "too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    bad();
  }
}
export function approvalLinkV2(origin, path, target) {
  const base = approvalLink(origin, path);
  if (!base) return null;
  if (!target) return base;
  return ["device", "session", "request"].includes(target.kind) &&
    isId(target.id)
    ? base + "#" + target.kind + "=" + target.id
    : null;
}
function dbFor(env) {
  check(env.DB, 503, "store_unavailable");
  return env.DB;
} // D1 binding without replicated sessions is primary-only.
function opts(env) {
  return {
    leaseSeconds: /^(?:1[0-9]|2[0-9]|30)$/.test(env.AAG_LEASE_SECONDS || "")
      ? Number(env.AAG_LEASE_SECONDS)
      : 30,
    pendingCap: pendingDeviceLimit(env),
    auditCap: auditLogLimit(env),
    auditDays: auditRetentionDays(env),
    pairHours: pairRetentionHours(env),
  };
}
// Private-key handle may be reused by warm requests; never cache a signed lease or session.
let cachedInput, cachedSigner;
function signingService(input) {
  check(
    typeof input === "string" && input.length > 0,
    503,
    "issuer_unavailable",
  );
  if (cachedInput !== input) {
    cachedInput = input;
    cachedSigner = issuer(input);
  }
  return cachedSigner;
}
export default {
  async fetch(req, env, ctx) {
    try {
      const u = new URL(req.url),
        p = u.pathname,
        m = req.method;
      check(u.protocol === "https:", 403, "https_required");
      check(
        !req.headers.has("Origin") || req.headers.get("Origin") === u.origin,
        403,
        "origin_denied",
      );
      const a = env.ADMIN_PATH || "/console";
      check(
        /^\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(a),
        503,
        "invalid_configuration",
      );
      const old = p.startsWith(a + "/") ? p.slice(a.length) : null;
      if (old?.startsWith("/auth/")) {
        const db = dbFor(env);
        return authRoute(req, env, db, old, u.origin, {
          send: json,
          body,
        }).catch((err) => error(err));
      }
      if (old === "/admin/notifications") {
        const db = dbFor(env);
        await requireOwner(req, env, db, u.origin, m !== "GET");
        if (m === "GET") return json(await notificationSettings(db, {}));
        check(m === "POST", 405);
        const settings = await body(req);
        if (
          settings?.provider === "bark" &&
          settings.credentials &&
          !Object.hasOwn(settings.credentials, "server")
        )
          check(
            settings.barkMode === "official",
            400,
            "explicit_bark_server_required",
          );
        return json(await changeNotification(db, {}, settings, a));
      }
      const admin = p.startsWith("/api/v2/admin/"),
        host = p.startsWith("/api/v2/host/");
      check(
        admin || (m === "POST" && (host || p === "/api/v2/pair")),
        404,
        "not_found",
      );
      const db = dbFor(env);
      if (admin) await requireOwner(req, env, db, u.origin, m !== "GET");
      const isPairing =
        (admin && p === "/api/v2/admin/pairing") || p === "/api/v2/pair";
      const h = new Hub(d1Store(db), {
        ...opts(env),
        signer: !admin ? await signingService(env.AAG_HUB_SIGNING_KEY) : null,
        pairKey: isPairing ? await challengeKey(db) : null,
        notify: (kind, id) => {
          ctx.waitUntil(notifyPending(db, {}, a, { kind, id }, approvalLinkV2));
        },
      });
      if (admin) {
        let parts = p.slice("/api/v2/admin/".length).split("/");
        return json(
          await h.admin(m, parts, m === "POST" ? await body(req) : null, u),
        );
      }
      check(!u.search && !req.headers.has("Cookie"), 400);
      const ip = (await hash(sourceIP(req))).slice(0, 2); // at most 4096 ingress buckets; no raw addresses in storage.
      if (p === "/api/v2/pair") {
        await h.limits();
        return json(await h.pair(await body(req), ip), 202);
      }
      const r = await h.peer(p, await body(req), ip);
      return json(r.body, r.status);
    } catch (err) {
      return error(err);
    }
  },
  async scheduled(_, env) {
    await new Hub(d1Store(dbFor(env)), opts(env)).prune();
  },
};
function error(err) {
  const code =
    Number.isInteger(err.code) && err.code >= 400 && err.code <= 599
      ? err.code
      : 503;
  const tag =
    err.tag ||
    {
      400: "invalid_request",
      401: "login_required",
      403: "denied",
      404: "not_found",
      405: "method_not_allowed",
      409: "stale_or_conflicting",
      429: "rate_limited",
    }[code] ||
    "unavailable";
  const res = json({ error: { code: tag, message: tag } }, code);
  if (err.retryAfter) res.headers.set("Retry-After", String(err.retryAfter));
  return res;
}
