import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createHash,
  randomBytes,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { Miniflare } from "miniflare";
import { loginOwner, browser } from "../../test/fixture.mjs";
import { approvalLinkV2 } from "./worker.mjs";
import { pathOk } from "./protocol.mjs";
const o = "https://owner.example",
  adm = "/api/v2/admin/",
  rand = () => randomBytes(16).toString("hex");
const key = () => {
  let { privateKey: k, publicKey: p } = generateKeyPairSync("ed25519"),
    raw = Buffer.from(p.export({ format: "jwk" }).x, "base64url"),
    wire = Buffer.concat([
      Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
      raw,
    ]);
  return {
    k,
    p,
    raw: raw.toString("base64"),
    ssh: "ssh-ed25519 " + wire.toString("base64"),
    fp:
      "SHA256:" +
      createHash("sha256").update(wire).digest("base64").replace(/=+$/, ""),
  };
};
const paths = [
  "hub/v2/core.mjs",
  "hub/v2/protocol.mjs",
  "hub/v2/store.mjs",
  "hub/v2/worker.mjs",
  "hub/v2/outcome.mjs",
  "worker/auth.mjs",
  "worker/limits.mjs",
  "worker/notifications.mjs",
  "shared/approval-links.mjs",
];
export async function fixture(
  overrides = {},
  outbound = async () => new Response('{"code":200}'),
) {
  const password = rand(),
    hub = key();
  const env = {
    DB: { type: "d1", id: "fresh-candidate" },
    ADMIN_PASSWORD: { type: "text", value: password },
    AAG_HUB_SIGNING_KEY: {
      type: "text",
      value: hub.k.export({ format: "der", type: "pkcs8" }).toString("base64"),
    },
    ...Object.fromEntries(
      Object.entries(overrides).map(([k, v]) => [
        k,
        { type: "text", value: v },
      ]),
    ),
  };
  const mf = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    telemetry: { enabled: false },
    enableDevRegistry: false,
    workers: [
      {
        dev: { outboundService: { type: "fetcher", handler: outbound } },
        config: {
          name: "isolated-v2",
          compatibilityDate: "2025-11-01",
          manifest: {
            mainModule: paths[3],
            modulesRoot: process.cwd(),
            modules: Object.fromEntries(
              paths.map((n) => [
                n,
                { type: "esm", contents: readFileSync(n, "utf8") },
              ]),
            ),
          },
          env,
        },
      },
    ],
  });
  try {
    const db = await mf.getD1Database("DB");
    const ddl = readFileSync("hub/v2/schema.sql", "utf8")
      .replace(/^--.*$/gm, "")
      .trim()
      .split(/;\n(?=(?:CREATE|PRAGMA|INSERT) )/)
      .filter(Boolean);
    await db.batch(ddl.map((s) => db.prepare(s)));
    const fetch = mf.dispatchFetch.bind(mf),
      sess = await loginOwner(fetch, o, password),
      owner = browser(fetch, o, sess);
    const admin = async (path, b) => owner(adm + path, b);
    const js = async (path, b) => {
      const r = await admin(path, b),
        v = await r.json();
      assert.equal(r.ok, true, path + " " + r.status + " " + JSON.stringify(v));
      return v;
    };
    const post = (path, b) =>
      fetch(o + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(b),
      });
    const code = (await js("pairing", { generate: true })).matching_code;
    const pair = async (k, n = "test host", c = code) =>
      post("/api/v2/pair", { public_key: k.raw, name: n, matching_code: c });
    const dk = key();
    const p = await pair(dk);
    let pairBody = await p.json();
    assert.equal(p.status, 202, JSON.stringify(pairBody));
    assert.equal(pairBody.hub_public_key, hub.raw);
    const device_id = pairBody.device_id;
    const pre = (op, data = {}, k = dk) => {
      let path = "/api/v2/host/" + op,
        inner = { device_id, nonce: rand(), issued_at: Date.now(), ...data },
        payload = Buffer.from(JSON.stringify(inner)).toString("base64url");
      return {
        path,
        inner,
        wire: {
          payload,
          signature: sign(
            null,
            Buffer.from("AAG2-HOST\n" + path + "\n" + payload),
            k.k,
          ).toString("base64url"),
        },
      };
    };
    const call = async (op, data = {}, k = dk) => {
      let { path, inner, wire } = pre(op, data, k),
        r = await post(path, wire),
        b = await r.json();
      if (r.ok) {
        assert(
          verify(
            null,
            Buffer.from("AAG2-HUB\n" + path + "\n" + b.payload),
            hub.p,
            Buffer.from(b.signature, "base64url"),
          ),
        );
        b = JSON.parse(Buffer.from(b.payload, "base64url"));
        assert.equal(b.nonce, inner.nonce);
        assert.equal(b.device_id, inner.device_id);
      }
      return { http: r.status, ...b };
    };
    return {
      hub,
      dk,
      db,
      mf,
      fetch,
      sess,
      password,
      admin,
      js,
      pair,
      code,
      device_id,
      pre,
      post,
      call,
    };
  } catch (e) {
    await mf.dispose();
    throw e;
  }
}
async function trust(f, effect = "allow") {
  let dev = f.device_id;
  await f.js("devices/" + dev + "/approve", {});
  const a = key(),
    agent = (await f.js("agents", { name: "test agent", public_key: a.ssh }))
      .id;
  assert.equal((await f.call("session-open", { fingerprint: a.fp })).http, 403);
  const policy = (
    await f.js("policies", {
      device_id: dev,
      agent_id: agent,
      kind: "session",
      resource_id: null,
      mode: "shell",
      effect,
      max_ttl_seconds: 2400,
    })
  ).id;
  assert.equal(
    (await f.call("key-check", { fingerprint: a.fp })).status,
    "trusted",
  );
  const s = await f.call("session-open", { fingerprint: a.fp });
  assert.equal(s.workspace, "a" + agent);
  assert.equal(s.status, effect === "allow" ? "active" : "pending");
  return { a, agent, policy, s, dev };
}
async function resource(f, x, kind, mode = "ro", effect = "ask") {
  const common = { device_id: x.dev, kind },
    cfg =
      kind === "directory"
        ? { path: "/srv/fixtures/project", max_mode: mode }
        : { action: "fixture-stat", max_mode: "once" };
  let row = await f.js("resources", {
    ...common,
    ...cfg,
    name: kind,
    max_ttl_seconds: 120,
  });
  let policy = await f.js("policies", {
    ...common,
    agent_id: x.agent,
    resource_id: row.id,
    mode: cfg.max_mode,
    effect,
    max_ttl_seconds: 60,
  });
  return {
    resource_id: row.id,
    kind,
    mode: cfg.max_mode,
    session_id: x.s.session_id,
    ttl_seconds: 50,
  };
}
test("owner-only: no public setup, same-origin/CSRF required, five bad attempts then lockout", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const path = adm + "devices/" + f.device_id + "/approve";
  assert.equal((await f.fetch(o + adm + "devices")).status, 401);
  assert.equal((await f.post(path, {})).status, 401);
  for (const [origin, csrf] of [
    [o, "wrong"],
    ["https://not-owner.example", f.sess.csrf],
  ])
    assert.equal(
      (
        await f.fetch(o + path, {
          method: "POST",
          headers: {
            Origin: origin,
            Cookie: f.sess.cookie,
            "X-AAG-CSRF": csrf,
            "Content-Type": "application/json",
          },
          body: "{}",
        })
      ).status,
      403,
    );
  assert.equal(
    (await f.fetch(o + path, { headers: { Cookie: f.sess.cookie } })).status,
    404,
  );
  assert.equal((await f.post("/auth/signup", {})).status, 404);
  for (let i = 0; i < 6; i++) {
    let r = await browser(f.fetch, o)("/auth/login", {
      password: "not-my-password-demo-only",
    });
    assert.equal(r.status, i === 5 ? 429 : 401);
  }
});
test("pair, opt-in, FIFO, no invalid code row, no implicit trust; wire signature/freshness/identity/replay binding", async (t) => {
  const f = await fixture({ PENDING_DEVICE_LIMIT: "2" });
  t.after(() => f.mf.dispose());
  assert.equal(
    (await f.pair(key(), "wrong", "incorrect-fixture-code")).status,
    403,
  );
  assert.equal((await f.js("devices")).items.length, 1);
  assert.equal((await f.call("status")).status, "pending");
  assert.equal(
    (await f.call("key-check", { fingerprint: key().fp })).http,
    403,
  );
  const bogus = key();
  assert.equal((await f.call("status", {}, bogus)).http, 403);
  assert.equal(
    (await f.call("status", { issued_at: Date.now() - 65000 })).http,
    403,
  );
  const { path, wire } = f.pre("status");
  assert.equal((await f.post(path, wire)).status, 202);
  assert.equal((await f.post(path, wire)).status, 409);
  assert.equal((await f.post("/api/v2/host/key-check", wire)).ok, false);
  const second = await (await f.pair(key(), "second")).json();
  await f.js("devices/" + second.device_id + "/approve", {});
  const third = await (await f.pair(key(), "third")).json();
  await f.pair(key(), "fourth");
  const list = (await f.js("devices")).items;
  assert(!list.some((r) => r.id === f.device_id));
  assert(list.some((r) => r.id === third.device_id));
  assert(list.some((r) => r.id === second.device_id && r.status === "trusted"));
});
test("standing shell, explicit directory RO, frozen grants, cross-host denial, bounded lease, no privilege on approval links", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const x = await trust(f),
    q = await resource(f, x, "directory");
  assert.equal((await f.call("request", { ...q, mode: "rw" })).http, 403);
  const ask = await f.call("request", q);
  assert.equal(ask.status, "pending");
  let l = await f.call("lease", { session_id: x.s.session_id });
  assert.equal(l.grants.length, 0);
  assert.equal(
    (
      await f.call("session-open", {
        fingerprint: x.a.fp,
        resume_session_id: x.s.session_id,
      })
    ).session_id,
    x.s.session_id,
  );
  await f.js("requests/" + ask.request_id + "/approve", {});
  l = await f.call("lease", { session_id: x.s.session_id });
  assert.equal(l.grants[0].path, "/srv/fixtures/project");
  assert.equal(l.grants[0].mode, "ro");
  assert.equal(l.grants[0].mount_path, "/aag/grants/" + q.resource_id);
  assert(
    l.lease_until <= Date.now() + 30000 &&
      l.lease_until <= l.grants[0].expires_at,
  );
  const other = key(),
    otherId = (await (await f.pair(other, "other")).json()).device_id;
  await f.js("devices/" + otherId + "/approve", {});
  assert.equal(
    (
      await f.call(
        "lease",
        { device_id: otherId, session_id: x.s.session_id },
        other,
      )
    ).http,
    403,
  );
  await f.js("requests/" + ask.request_id + "/revoke", {});
  assert.deepEqual(
    (await f.call("lease", { session_id: x.s.session_id })).grants,
    [],
  );
  await f.js("sessions/" + x.s.session_id + "/revoke", {});
  assert.equal(
    (await f.call("lease", { session_id: x.s.session_id })).http,
    403,
  );
});
test("one-shot exact action; forbid auto allow/unknown arg, atomic consume even under parallel requests, revoke and expiry", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const x = await trust(f, "ask");
  const pend = await f.call("lease", { session_id: x.s.session_id });
  assert.equal(pend.status, "pending");
  assert(!("lease_until" in pend));
  await f.js("sessions/" + x.s.session_id + "/approve", {});
  let q = await resource(f, x, "command");
  assert.equal(
    (
      await f.admin("policies", {
        device_id: x.dev,
        agent_id: x.agent,
        resource_id: q.resource_id,
        kind: "command",
        mode: "once",
        effect: "allow",
        max_ttl_seconds: 40,
      })
    ).status,
    400,
  );
  assert.equal(
    (await f.call("request", { ...q, argv: ["arbitrary"] })).http,
    400,
  );
  const ask = await f.call("request", q);
  let claim = { session_id: q.session_id, request_id: ask.request_id };
  assert.equal((await f.call("consume", claim)).http, 403);
  await f.js("requests/" + ask.request_id + "/approve", {});
  const results = await Promise.all(
    Array.from({ length: 5 }, () => f.call("consume", claim)),
  );
  assert.deepEqual(
    results.map((r) => r.http).sort(),
    [200, 403, 403, 403, 403],
  );
  const won = results.find((r) => r.http === 200);
  assert.equal(won.action, "fixture-stat");
  assert.equal(won.resource_id, q.resource_id);
  assert.equal(won.fingerprint, x.a.fp);
  const another = await f.call("request", q);
  await f.js("requests/" + another.request_id + "/approve", {});
  await f.db
    .prepare("UPDATE requests SET expires_at=1 WHERE id=?")
    .bind(another.request_id)
    .run();
  assert.equal(
    (await f.call("consume", { ...claim, request_id: another.request_id }))
      .http,
    403,
  );
  await f.js("devices/" + x.dev + "/revoke", {});
  assert.equal((await f.call("key-check", { fingerprint: x.a.fp })).http, 403);
  assert.equal((await f.pair(f.dk)).status, 403);
});
test("query pagination, lexical paths, secret-free bounded audit and production-independent notification mock", async (t) => {
  const deliveries = [];
  const f = await fixture({ AUDIT_LOG_LIMIT: "5" }, async (req) => {
    deliveries.push({ url: req.url, json: await req.json() });
    return new Response('{"code":200}');
  });
  t.after(() => f.mf.dispose());
  const r = await browser(
    f.fetch,
    o,
    f.sess,
  )("/admin/notifications", {
    provider: "bark",
    rev: 0,
    op: "save",
    enabled: true,
    barkMode: "custom",
    linkOrigin: o,
    credentials: {
      key: "testkey-receiver-fixture",
      server: "https://push.example.org",
    },
  });
  assert.equal(r.status, 200, await r.text());
  const x = await trust(f),
    q = await resource(f, x, "directory");
  for (const p of [
    "/",
    "/srv/../etc",
    "/srv//x",
    "/srv/a\\b",
    "/tmp/%2e%2e",
    "/tmp/a\n",
  ]) {
    assert(!pathOk(p));
    assert.equal(
      (
        await f.admin("resources", {
          device_id: x.dev,
          name: "bad path",
          kind: "directory",
          path: p,
          max_mode: "ro",
          max_ttl_seconds: 10,
        })
      ).status,
      400,
    );
  }
  const ask = await f.call("request", q);
  assert.equal(ask.status, "pending");
  for (let i = 0; i < 40 && !deliveries.length; i++)
    await new Promise((r) => setTimeout(r, 25));
  assert(
    deliveries.some(
      (v) =>
        v.url === "https://push.example.org/push" &&
        v.json.url === o + "/console#request=" + ask.request_id,
    ),
    JSON.stringify(deliveries),
  );
  const logs = (await f.js("audit")).items;
  assert(logs.length <= 5);
  assert(!JSON.stringify(logs).includes(f.code));
  assert(!JSON.stringify(logs).includes("testkey-receiver-fixture"));
  const page = await f.js("audit?limit=1");
  assert.equal(page.items.length, 1);
  assert(page.next_cursor);
  const next = await f.js("audit?limit=1&cursor=" + page.next_cursor);
  assert.notEqual(next.items[0].id, page.items[0].id);
  assert.equal(
    approvalLinkV2(o, "/console", { kind: "request", id: "bad" }),
    null,
  );
});
test("signed outcomes bind exact scopes and states; retries idempotent; contradictory results rejected; revoked device may attest stop only", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const x = await trust(f),
    dir = await resource(f, x, "directory"),
    cmd = await resource(f, x, "command");
  const sid = x.s.session_id,
    p = await f.call("request", dir),
    c = await f.call("request", cmd),
    ackD = {
      session_id: sid,
      kind: "directory",
      subject_id: p.request_id,
      resource_id: dir.resource_id,
      mode: "ro",
    },
    ackC = {
      session_id: sid,
      kind: "command",
      subject_id: c.request_id,
      resource_id: cmd.resource_id,
      action: "fixture-stat",
    };
  assert.equal(
    (await f.call("outcome", { ...ackD, result: "mounted" })).http,
    409,
  );
  assert.equal(
    (await f.call("outcome", { ...ackC, result: "completed" })).http,
    409,
  );
  await f.js("requests/" + p.request_id + "/approve", {});
  let mounted = await f.call("outcome", { ...ackD, result: "mounted" });
  assert.equal(mounted.status, "recorded");
  assert.equal(
    (
      await f.call("outcome", {
        ...ackD,
        resource_id: rand(),
        result: "mounted",
      })
    ).http,
    409,
  );
  assert.equal(
    (await f.call("outcome", { ...ackD, mode: "rw", result: "mounted" })).http,
    409,
  );
  await f.js("requests/" + c.request_id + "/approve", {});
  await f.call("consume", { session_id: sid, request_id: c.request_id });
  let cs = await Promise.all(
    ["completed", "failed"].map((result) =>
      f.call("outcome", { ...ackC, result }),
    ),
  );
  assert.deepEqual(cs.map((r) => r.http).sort(), [200, 409]);
  let first = cs.find((r) => r.http === 200);
  const dup = await f.call("outcome", { ...ackC, result: first.result });
  assert.equal(dup.recorded_at, first.recorded_at);
  assert.equal(
    (
      await f.call("outcome", {
        ...ackC,
        result: first.result,
        stdout: "secret",
      })
    ).http,
    400,
  );
  await f.js("requests/" + p.request_id + "/revoke", {});
  assert.equal(
    (await f.js("requests")).items.find((r) => r.id === p.request_id)
      .host_outcome,
    "mounted",
  );
  assert.equal(
    (await f.call("outcome", { ...ackD, result: "removed" })).status,
    "recorded",
  );
  assert.equal(
    (await f.call("outcome", { ...ackD, result: "mounted" })).http,
    409,
  );
  const sess = {
    session_id: sid,
    kind: "session",
    subject_id: sid,
    result: "stopped",
  };
  assert.equal((await f.call("outcome", sess)).http, 409);
  const other = key(),
    otherId = (await (await f.pair(other)).json()).device_id;
  await f.js("devices/" + otherId + "/approve", {});
  await f.js("devices/" + x.dev + "/revoke", {});
  assert.equal(
    (await f.js("sessions")).items.find((r) => r.id === sid).host_outcome,
    null,
  );
  assert.equal(
    (await f.call("outcome", { ...sess, device_id: otherId }, other)).http,
    409,
  );
  const stopped = await f.call("outcome", sess);
  assert.equal(stopped.status, "recorded");
  assert.equal(
    (await f.call("outcome", sess)).recorded_at,
    stopped.recorded_at,
  );
  assert.equal((await f.call("lease", { session_id: sid })).http, 403);
  assert.equal(
    (await f.js("sessions")).items.find((r) => r.id === sid).host_outcome,
    "stopped",
  );
  const events = (await f.js("audit?limit=100")).items.filter(
    (r) => r.kind === "host-report",
  );
  assert.equal(events.length, 4);
  assert(
    events.every(
      (e) =>
        e.device_id === x.dev && e.agent_id === x.agent && e.session_id === sid,
    ),
  );
});
test("D1 steady-state lease budget from workerd metadata, without relaxing signed nonce or extending privilege", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const x = await trust(f),
    { Hub } = await import("./core.mjs"),
    { issuer } = await import("./protocol.mjs");
  let cost = [];
  async function record(sql, args) {
    const r = await f.db
      .prepare(sql)
      .bind(...args)
      .all();
    cost.push([sql.split(" ")[0], r.meta.rows_read, r.meta.rows_written]);
    return r;
  }
  const store = {
    one: async (q, ...a) => (await record(q, a)).results[0] || null,
    all: async (q, ...a) => (await record(q, a)).results,
    run: async (q, ...a) => (await record(q, a)).meta.changes,
  };
  const h = new Hub(store, {
    signer: await issuer(
      f.hub.k.export({ format: "der", type: "pkcs8" }).toString("base64"),
    ),
  });
  let nonce;
  for (let i = 0; i < 2; i++) {
    let q = f.pre("lease", { session_id: x.s.session_id });
    cost = [];
    nonce = q.inner.nonce;
    assert.equal((await h.peer(q.path, q.wire, "meter-bucket")).status, 200);
  }
  const active = cost.reduce((sum, x) => sum + x[2], 0),
    read = cost.reduce((sum, x) => sum + x[1], 0);
  const cleanup = (
    await f.db
      .prepare("DELETE FROM nonces WHERE device_id=? AND nonce=?")
      .bind(x.dev, nonce)
      .run()
  ).meta.rows_written;
  t.diagnostic(
    JSON.stringify({
      steadyRowsWritten: active,
      steadyRowsRead: read,
      replayExpiryRowsWritten: cleanup,
      normalRenewSeconds: 20,
      rowsPerFullActiveDay: (active + cleanup) * 4320,
    }),
  );
  assert(active >= 3 && active <= 10 && cleanup >= 1 && cleanup <= 4);
});
test("no implicit official Bark fallback and bounded session rows even for trusted host", async (t) => {
  const f = await fixture({ BARK_DEVICE_KEY: "legacy-key-must-not-activate" });
  t.after(() => f.mf.dispose());
  const b = browser(f.fetch, o, f.sess);
  const ns = await (await b("/admin/notifications")).json();
  assert(!ns.channels.find((x) => x.provider === "bark").enabled);
  const silent = await b("/admin/notifications", {
    provider: "bark",
    op: "save",
    rev: 0,
    enabled: true,
    credentials: { key: "fixture-key-for-test" },
  });
  assert.equal(silent.status, 400);
  const x = await trust(f);
  for (let i = 1; i < 8; i++)
    assert.equal(
      (await f.call("session-open", { fingerprint: x.a.fp })).http,
      200,
    );
  assert.equal(
    (await f.call("session-open", { fingerprint: x.a.fp })).http,
    403,
  );
  assert.equal(
    (
      await f.call("session-open", {
        fingerprint: x.a.fp,
        resume_session_id: x.s.session_id,
      })
    ).http,
    200,
  );
});
test("lease duration can shrink, replay+sliding quota are atomic, and quota never extends a prior lease", async (t) => {
  const f = await fixture({ AAG_LEASE_SECONDS: "12" });
  t.after(() => f.mf.dispose());
  const x = await trust(f),
    q = f.pre("lease", { session_id: x.s.session_id });
  let r = await f.post(q.path, q.wire),
    env = await r.json();
  assert.equal(r.status, 200);
  let v = JSON.parse(Buffer.from(env.payload, "base64url"));
  assert(
    v.lease_until <= Date.now() + 12000 && v.lease_until > Date.now() + 9000,
  );
  assert.equal((await f.post(q.path, q.wire)).status, 409);
  await f.db.batch(
    Array.from({ length: 240 }, () =>
      f.db
        .prepare("INSERT INTO nonces(device_id,nonce,expires_at) VALUES(?,?,?)")
        .bind(x.dev, rand(), Date.now() + 65000),
    ),
  );
  assert.equal(
    (await f.call("lease", { session_id: x.s.session_id })).http,
    429,
  );
});
test("host response bounds: 32 outstanding grants, encoded Unicode path limit; full signed lease stays below 64 KiB", async (t) => {
  const f = await fixture();
  t.after(() => f.mf.dispose());
  const x = await trust(f);
  assert(!pathOk("/" + "汉".repeat(342)));
  let path = "/" + "a".repeat(1023);
  assert(pathOk(path));
  for (let i = 0; i < 33; i++) {
    let row = await f.js("resources", {
      device_id: x.dev,
      name: "limit-" + i,
      kind: "directory",
      path,
      max_mode: "ro",
      max_ttl_seconds: 300,
    });
    await f.js("policies", {
      device_id: x.dev,
      agent_id: x.agent,
      resource_id: row.id,
      kind: "directory",
      mode: "ro",
      effect: "allow",
      max_ttl_seconds: 240,
    });
    assert.equal(
      (
        await f.call("request", {
          session_id: x.s.session_id,
          kind: "directory",
          resource_id: row.id,
          mode: "ro",
          ttl_seconds: 180,
        })
      ).http,
      i < 32 ? 200 : 403,
    );
  }
  const q = f.pre("lease", { session_id: x.s.session_id }),
    r = await f.post(q.path, q.wire),
    b = await r.text();
  assert.equal(r.status, 200);
  assert(Buffer.byteLength(b) < 65536);
  const lease = JSON.parse(Buffer.from(JSON.parse(b).payload, "base64url"));
  assert.equal(lease.grants.length, 32);
});
