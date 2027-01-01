// Provider addresses and notification text are constants. No URL supplied by
// an agent, owner form or upstream response is used as an outgoing destination.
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
function validate(provider, value) {
  const fields = provider === "telegram" ? ["key", "chat"] : ["key"];
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== fields.length ||
    Object.keys(value).some((k) => !fields.includes(k)) ||
    !valid(value.key, keyRE[provider]) ||
    (provider === "telegram" && !valid(value.chat, /^-?[1-9]\d{0,19}$/))
  )
    fail(400, "invalid channel credentials");
  return Object.fromEntries(fields.map((k) => [k, value[k]]));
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
    "SELECT provider,sealed,legacy,enabled,rev FROM notification_channels WHERE provider=?",
    provider,
  ).first();
export async function notificationSettings(db, env) {
  const { results } = await db
    .prepare(
      "SELECT provider,sealed,legacy,enabled,rev FROM notification_channels",
    )
    .all();
  return {
    channels: providers.map((p) =>
      channel(
        p,
        results.find((r) => r.provider === p),
        env,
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
async function transfer(p, c, purpose) {
  const title = purpose === "test" ? "通知测试" : "授权提醒",
    text = purpose === "test" ? testText : pendingText;
  let url, data;
  switch (p) {
    case "bark":
      url = "https://api.day.app/push";
      data = { device_key: c.key, title, body: text };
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
async function deliver(db, env, row, p, purpose) {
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
    if (await transfer(p, value, purpose)) status = "accepted";
  } catch {
    /* Upstream exceptions may contain credential-bearing URLs. */
  }
  await audit(db, p, purpose + ":" + status);
  return status;
}
export async function notifyPending(db, env) {
  const { results } = await db
    .prepare(
      "SELECT provider,sealed,legacy,enabled,rev FROM notification_channels",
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
      ),
    ),
  );
}
export async function changeNotification(db, env, b) {
  const p = b.provider;
  if (!providers.includes(p) || !Number.isSafeInteger(b.rev) || b.rev < 0)
    fail(400, "invalid notification channel");
  const old = await rowFor(db, p),
    state = channel(p, old, env);
  if (b.rev !== state.rev) fail(409, "settings changed");
  if (b.op === "test") {
    if (!state.configured) fail(409, "channel is not configured");
    const status = await deliver(db, env, old, p, "test");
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
    sealed = await seal(db, p, validate(p, b.credentials));
    legacy = false;
  }
  const enabled = !clear && b.enabled;
  if (enabled && !sealed && !legacy) fail(400, "credentials required");
  const next = [sealed, Number(legacy), Number(enabled)];
  const stmt = old
    ? q(
        db,
        "UPDATE notification_channels SET sealed=?,legacy=?,enabled=?,rev=rev+1 WHERE provider=? AND rev=?",
        ...next,
        p,
        b.rev,
      )
    : q(
        db,
        "INSERT OR IGNORE INTO notification_channels(sealed,legacy,enabled,provider,rev) VALUES(?,?,?,?,1)",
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
    channel: channel(
      p,
      { provider: p, sealed, legacy, enabled, rev: b.rev + 1 },
      env,
    ),
  };
}
