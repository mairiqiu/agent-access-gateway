import {
  approvalLink,
  canonicalApprovalOrigin,
} from "../shared/approval-links.mjs";
// Only the owner can choose a public HTTPS Bark destination. Agent input and
// provider responses can never select an endpoint or change notification text.
const providers = ["bark", "telegram", "pushplus", "serverchan"];
const enc = new TextEncoder();
const b64 = (v) => btoa(String.fromCharCode(...new Uint8Array(v)));
const unb64 = (v) => Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
const q = (db, s, ...args) => db.prepare(s).bind(...args);
function fail(code, msg, retryAfter) {
  throw Object.assign(new Error(msg), { code, retryAfter });
}
const limits = { test: 30, pending: 15 };
const testText = "这是一条通知渠道测试，不需要审批。";
const pendingText = "有新的授权申请，请打开你已收藏的管理页查看。";
async function encryptionKey(db, create = false) {
  let row = await db
    .prepare("SELECT material FROM notification_key WHERE id=1")
    .first();
  if (!row && create) {
    await q(
      db,
      "INSERT OR IGNORE INTO notification_key(id,material) VALUES(1,?)",
      b64(crypto.getRandomValues(new Uint8Array(32))),
    ).run();
    row = await db
      .prepare("SELECT material FROM notification_key WHERE id=1")
      .first();
  }
  if (!row) throw Error("notification key unavailable");
  return crypto.subtle.importKey("raw", unb64(row.material), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
const aad = (provider) => enc.encode("aag:notification:v1:" + provider);
async function seal(db, provider, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(provider) },
    await encryptionKey(db, true),
    enc.encode(JSON.stringify(value)),
  );
  return "v1." + b64(iv) + "." + b64(cipher);
}
async function open(db, provider, sealed) {
  const [v, i, c] = sealed.split(".");
  if (v !== "v1") throw Error("notification settings unavailable");
  const clear = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(i), additionalData: aad(provider) },
    await encryptionKey(db),
    unb64(c),
  );
  return JSON.parse(new TextDecoder().decode(clear));
}
const keyRE = {
  bark: /^[A-Za-z0-9_-]{6,128}$/,
  telegram: /^[1-9]\d{4,19}:[A-Za-z0-9_-]{20,128}$/,
  pushplus: /^[A-Za-z0-9_-]{8,128}$/,
  serverchan: /^SCT[A-Za-z0-9_-]{8,200}$/,
};
function valid(s, re) {
  return typeof s === "string" && s.trim() === s && re.test(s);
}
// Only public HTTPS DNS names, optionally with a simple reverse-proxy prefix.
// Do not use a DNS preflight, which races the final lookup. On Workers the
// global public fetch enforces the private-address block at connection time.
const barkOfficial = "https://api.day.app";
function barkBase(raw, key) {
  const bad = () => fail(400, "invalid Bark server");
  if (
    typeof raw !== "string" ||
    raw.length > 512 ||
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9_-]+)*\/?$/i.test(raw)
  )
    bad();
  let u;
  try {
    u = new URL(raw);
  } catch {
    bad();
  }
  const h = u.hostname;
  const labels = h.split(".");
  if (
    labels.length < 2 ||
    h.length > 253 ||
    !labels.every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)) ||
    !/^[a-z]{2,63}$/.test(labels.at(-1)) ||
    /(?:^|\.)(?:localhost|local|localdomain|lan|home|internal|intranet|invalid|test|onion|alt|arpa)$/.test(
      h,
    ) ||
    h === "metadata.google.com" ||
    h === "metadata.goog" ||
    h === "api.day.app" ||
    h.endsWith(".api.day.app") ||
    (u.port && !["2053", "2083", "2087", "2096", "8443"].includes(u.port)) ||
    u.pathname.split("/").includes(key) ||
    /\/push\/?$/i.test(u.pathname)
  )
    bad();
  return u.origin + u.pathname.replace(/\/$/, "");
}
function validate(provider, value) {
  const fields =
    provider === "telegram"
      ? ["key", "chat"]
      : provider === "bark" && value && Object.hasOwn(value, "server")
        ? ["key", "server"]
        : ["key"];
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== fields.length ||
    Object.keys(value).some((k) => !fields.includes(k)) ||
    !valid(value.key, keyRE[provider]) ||
    (provider === "telegram" && !valid(value.chat, /^-?[1-9]\d{0,19}$/))
  )
    fail(400, "invalid channel credentials");
  return Object.fromEntries(
    fields.map((k) => [
      k,
      k === "server" ? barkBase(value.server, value.key) : value[k],
    ]),
  );
}
function channel(provider, row, env) {
  const legacy =
    provider === "bark" && (!row || !!row.legacy) && !!env.BARK_DEVICE_KEY;
  const configured = !!row?.sealed || legacy;
  return {
    provider,
    configured,
    enabled: configured && (row ? !!row.enabled : legacy),
    source: legacy ? "worker" : row?.sealed ? "settings" : "none",
    rev: row?.rev || 0,
  };
}
const rowFor = (db, provider) =>
  q(
    db,
    "SELECT provider,sealed,legacy,enabled,rev,link_origin FROM notification_channels WHERE provider=?",
    provider,
  ).first();
async function publicChannel(provider, row, env, db) {
  const state = channel(provider, row, env);
  if (provider !== "bark") return state;
  // Return only the delivery mode. Neither the server URL nor key is echoed.
  const custom =
    row?.sealed &&
    Object.hasOwn(await open(db, provider, row.sealed), "server");
  return {
    ...state,
    barkMode: custom || !state.configured ? "custom" : "official",
    linkOrigin: row?.link_origin || null,
  };
}
export async function notificationSettings(db, env) {
  const { results } = await db
    .prepare(
      "SELECT provider,sealed,legacy,enabled,rev,link_origin FROM notification_channels",
    )
    .all();
  return {
    channels: await Promise.all(
      providers.map((p) =>
        publicChannel(
          p,
          results.find((r) => r.provider === p),
          env,
          db,
        ),
      ),
    ),
  };
}
async function audit(db, provider, detail) {
  await q(
    db,
    "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'notification',?,?)",
    provider,
    detail,
  ).run();
}
// An accepted response means only that the service accepted a message. Never
// pass provider response text/diagnostics/URLs back to the browser or logs.
async function transfer(p, c, purpose, link = null) {
  const title = purpose === "test" ? "通知测试" : "授权提醒",
    text = purpose === "test" ? testText : pendingText;
  let url, data;
  switch (p) {
    case "bark":
      url = (Object.hasOwn(c, "server") ? c.server : barkOfficial) + "/push";
      data = {
        device_key: c.key,
        title,
        body: text,
        ...(link ? { url: link } : {}),
      };
      break;
    case "telegram":
      url = "https://api.telegram.org/bot" + c.key + "/sendMessage";
      data = { chat_id: c.chat, text: title + "：" + text };
      break;
    case "pushplus":
      url = "https://www.pushplus.plus/send";
      data = { token: c.key, title, content: text, template: "txt" };
      break;
    case "serverchan":
      url = "https://sctapi.ftqq.com/" + c.key + ".send";
      data = new URLSearchParams({ title, desp: text });
      break;
    default:
      throw Error("unsupported channel");
  }
  const opts = {
    method: "POST",
    // Use manual (supported by the pinned Workers date); reject every 3xx below.
    redirect: "manual",
    signal: AbortSignal.timeout(4000),
    headers: {
      "Content-Type":
        p === "serverchan"
          ? "application/x-www-form-urlencoded"
          : "application/json",
    },
    body: p === "serverchan" ? data.toString() : JSON.stringify(data),
  };
  const r = await fetch(url, opts);
  if (!r.ok || !r.body) {
    await r.body?.cancel();
    return false;
  }
  // Some providers return metadata about the recipient. Discard it; only
  // the documented success flag is used, with bounded response memory.
  const reader = r.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 32768) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let off = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, off);
    off += chunk.length;
  }
  const result = JSON.parse(new TextDecoder().decode(bytes));
  return p === "telegram"
    ? result?.ok === true
    : result?.code === (p === "serverchan" ? 0 : 200);
}
async function deliver(
  db,
  env,
  row,
  p,
  purpose,
  adminPath,
  target = null,
  makeLink = approvalLink,
) {
  const state = channel(p, row, env);
  if (!state.configured || (purpose === "pending" && !state.enabled))
    return "disabled";
  const r = await q(
    db,
    `INSERT INTO notification_throttles(provider,purpose,last_at) VALUES(?,?,unixepoch())
 ON CONFLICT(provider,purpose) DO UPDATE SET last_at=excluded.last_at WHERE last_at<=unixepoch()-?`,
    p,
    purpose,
    limits[purpose],
  ).run();
  if (!r.meta.changes) return "throttled";
  let status = "failed";
  try {
    const value = validate(
      p,
      state.source === "worker"
        ? { key: env.BARK_DEVICE_KEY }
        : await open(db, p, row.sealed),
    );
    const link =
      p === "bark" && row?.link_origin
        ? makeLink(row.link_origin, adminPath, target)
        : null;
    if (await transfer(p, value, purpose, link)) status = "accepted";
  } catch {
    /* Upstream exceptions may contain credential-bearing URLs. */
  }
  await audit(db, p, purpose + ":" + status);
  return status;
}
export async function notifyPending(
  db,
  env,
  adminPath,
  target,
  makeLink = approvalLink,
) {
  const { results } = await db
    .prepare(
      "SELECT provider,sealed,legacy,enabled,rev,link_origin FROM notification_channels",
    )
    .all();
  await Promise.allSettled(
    providers.map((p) =>
      deliver(
        db,
        env,
        results.find((r) => r.provider === p),
        p,
        "pending",
        adminPath,
        target,
        makeLink,
      ),
    ),
  );
}
export async function changeNotification(db, env, b, adminPath) {
  const p = b.provider;
  if (!providers.includes(p) || !Number.isSafeInteger(b.rev) || b.rev < 0)
    fail(400, "invalid notification channel");
  const old = await rowFor(db, p),
    state = channel(p, old, env);
  if (b.rev !== state.rev) fail(409, "settings changed");
  if (b.op === "test") {
    if (!state.configured) fail(409, "channel is not configured");
    const status = await deliver(db, env, old, p, "test", adminPath);
    if (status === "throttled") fail(429, "test cooldown", limits.test);
    return { status };
  }
  if (
    !["save", "clear"].includes(b.op) ||
    (b.op === "save" && typeof b.enabled !== "boolean")
  )
    fail(400, "invalid notification operation");
  const clear = b.op === "clear";
  let sealed = clear ? null : old?.sealed || null,
    legacy = !clear && state.source === "worker";
  if (!clear && b.credentials !== undefined) {
    const nextCreds = validate(p, b.credentials);
    // An old client must not silently reset a self-hosted channel to official
    // when it submits only a replacement Key. Switching hosts is explicit.
    if (
      p === "bark" &&
      !Object.hasOwn(nextCreds, "server") &&
      old?.sealed &&
      Object.hasOwn(await open(db, p, old.sealed), "server") &&
      b.barkMode !== "official"
    )
      fail(400, "choose Bark server explicitly");
    if (
      p === "bark" &&
      b.barkMode !== undefined &&
      b.barkMode !==
        (Object.hasOwn(nextCreds, "server") ? "custom" : "official")
    )
      fail(400, "Bark server required");
    sealed = await seal(db, p, nextCreds);
    legacy = false;
  }
  const enabled = !clear && b.enabled;
  if (enabled && !sealed && !legacy) fail(400, "credentials required");
  // A link is explicitly configured by the authenticated owner, never
  // inferred from the request Host or an agent's registration origin.
  let linkOrigin = null;
  if (p === "bark" && !clear) {
    if (b.linkOrigin !== undefined && b.linkOrigin !== null) {
      linkOrigin = canonicalApprovalOrigin(b.linkOrigin);
      if (!linkOrigin) fail(400, "invalid approval link origin");
    } else if (b.linkOrigin === undefined && b.credentials === undefined)
      linkOrigin = old?.link_origin || null;
  } else if (b.linkOrigin !== undefined && b.linkOrigin !== null)
    fail(400, "approval link is Bark only");
  const next = [sealed, Number(legacy), Number(enabled), linkOrigin];
  const stmt = old
    ? q(
        db,
        "UPDATE notification_channels SET sealed=?,legacy=?,enabled=?,link_origin=?,rev=rev+1 WHERE provider=? AND rev=?",
        ...next,
        p,
        b.rev,
      )
    : q(
        db,
        "INSERT OR IGNORE INTO notification_channels(sealed,legacy,enabled,link_origin,provider,rev) VALUES(?,?,?,?,?,1)",
        ...next,
        p,
      );
  // Log in the same transaction only when this compare-and-swap won.
  const [r] = await db.batch([
    stmt,
    q(
      db,
      "INSERT INTO events(at,kind,subject,detail) SELECT unixepoch(),'notification',?,? WHERE changes()=1",
      p,
      clear ? "cleared" : enabled ? "saved:on" : "saved:off",
    ),
  ]);
  if (!r.meta.changes) fail(409, "settings changed");
  return {
    channel: await publicChannel(
      p,
      {
        provider: p,
        sealed,
        legacy,
        enabled,
        link_origin: linkOrigin,
        rev: b.rev + 1,
      },
      env,
      db,
    ),
  };
}
