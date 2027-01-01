import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync, sign } from "node:crypto";
import {
  emulator,
  migrate,
  loginOwner,
  browser,
  seedTrustedFixture,
} from "./fixture.mjs";
const O = "https://unit.example",
  P = "/fixture-private-notifications",
  path = "/admin/notifications";
const random = () => randomBytes(24).toString("hex");
const wait = async (fn) => {
  for (let i = 0; i < 160; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("expected asynchronous action did not finish");
};
const json = (v) =>
  new Response(JSON.stringify(v), {
    headers: { "Content-Type": "application/json" },
  });
async function fixture(legacy, callback) {
  const pw = random();
  const mf = emulator(
    pw,
    {
      ADMIN_PATH: { type: "text", value: P },
      ...(legacy ? { BARK_DEVICE_KEY: { type: "text", value: legacy } } : {}),
    },
    callback,
  );
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const fetcher = mf.dispatchFetch.bind(mf);
    const guest = browser(fetcher, O, null, P),
      owner = browser(fetcher, O, await loginOwner(fetcher, O, pw, P), P);
    return { mf, db, owner, guest, fetcher };
  } catch (e) {
    await mf.dispose();
    throw e;
  }
}
async function setupActor(db, owner, guest, suffix = "") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const wire = Buffer.concat([
    Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
    raw,
  ]).toString("base64");
  assert.equal(
    (
      await owner("/admin/agent", {
        id: "fixture-agent" + suffix,
        pub: "ssh-ed25519 " + wire,
      })
    ).status,
    201,
  );
  const device = "fixture-nas" + suffix;
  const { credential } = await seedTrustedFixture(db, device);
  const challenge = await (
    await guest("/api/challenge", {
      agent: "fixture-agent" + suffix,
      device,
      action: "login",
    })
  ).json();
  return {
    wire,
    credential,
    payload: {
      id: challenge.id,
      signature: sign(
        null,
        Buffer.from(challenge.message),
        privateKey,
      ).toString("base64"),
    },
  };
}
test("four write-only channels, owner+origin+CSRF, same-origin transport independent of hidden management location, accepted vs delivered", async () => {
  const calls = [];
  let mode = "ok";
  const { mf, db, owner, guest, fetcher } = await fixture(null, async (req) => {
    const url = new URL(req.url);
    calls.push({ url, body: await req.text(), method: req.method });
    if (mode === "redirect")
      return new Response("", {
        status: 302,
        headers: { Location: "https://example.invalid/never" },
      });
    if (mode === "failure")
      return json({ code: 999, message: "never-echo-provider-errors" });
    return json(
      url.hostname === "api.telegram.org"
        ? { ok: true }
        : url.hostname === "sctapi.ftqq.com"
          ? { code: 0 }
          : { code: 200 },
    );
  });
  try {
    const pk = {
      bark: { key: random() },
      telegram: { key: "123456789:" + random(), chat: "-100123456789" },
      pushplus: { key: random() },
      serverchan: { key: "SCT" + random() },
    };
    const list = async () => (await (await owner(path)).json()).channels;
    const save = (provider, rev, op = "save", extra = {}) =>
      owner(path, { provider, rev, op, ...extra });
    const initial = await list();
    assert.equal(initial.length, 4);
    assert(initial.every((x) => !x.configured && !x.enabled));
    assert.equal(calls.length, 0);
    assert.equal((await guest(path)).status, 401);
    assert.equal((await fetcher(O + "/console" + path)).status, 404);
    const update = {
      provider: "bark",
      rev: 0,
      op: "save",
      credentials: pk.bark,
      enabled: true,
    };
    assert.equal((await owner(path, update, { "X-AAG-CSRF": "" })).status, 403);
    assert.equal(
      (await owner(path, update, { Origin: "https://example.invalid" })).status,
      403,
    );
    assert.equal(
      (
        await owner(path, {
          ...update,
          credentials: { key: "https://example.invalid/secret" },
        })
      ).status,
      400,
    );
    for (const [provider, credentials] of Object.entries(pk)) {
      const res = await save(provider, 0, "save", {
        enabled: true,
        credentials,
      });
      assert.equal(res.status, 200);
      assert(!JSON.stringify(await res.json()).includes(credentials.key));
    }
    const metadata = JSON.stringify(await list());
    const raw = JSON.stringify(
      (await db.prepare("SELECT * FROM notification_channels").all()).results,
    );
    const secretStrings = [
      ...Object.values(pk).map((x) => x.key),
      pk.telegram.chat,
    ];
    for (const k of secretStrings) {
      assert(!metadata.includes(k));
      assert(!raw.includes(k));
    }
    assert.equal(calls.length, 0, "config never sends");
    assert.equal((await save("bark", 0, "clear")).status, 409);
    const staleRace = await Promise.all([
      save("bark", 1, "save", { enabled: true }),
      save("bark", 1, "save", { enabled: true }),
    ]);
    assert.deepEqual(staleRace.map((r) => r.status).sort(), [200, 409]);
    const a = await setupActor(db, owner, guest);
    const bad = {
      ...a.payload,
      signature: Buffer.alloc(64).toString("base64"),
    };
    assert.equal((await guest("/api/request", bad)).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await guest("/api/request", a.payload)).status, 201);
    assert.equal((await guest("/api/request", a.payload)).status, 200);
    await wait(
      async () =>
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM events WHERE detail='pending:accepted'",
            )
            .first()
        ).n === 4,
    );
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.map((c) => c.url.hostname).sort(), [
      "api.day.app",
      "api.telegram.org",
      "sctapi.ftqq.com",
      "www.pushplus.plus",
    ]);
    for (const c of calls) {
      assert.equal(c.method, "POST");
      assert(!c.url.search);
      assert(decodeURIComponent(c.body).includes("已收藏"));
      for (const s of [
        P,
        O,
        "fixture-nas",
        "fixture-agent",
        a.wire,
        a.credential,
        a.payload.signature,
      ])
        assert(!c.body.includes(s) && !c.url.href.includes(s));
    }
    const bark = calls.find((x) => x.url.hostname === "api.day.app");
    assert.equal(bark.url.pathname, "/push");
    assert.equal(JSON.parse(bark.body).device_key, pk.bark.key);
    const tg = calls.find((x) => x.url.hostname === "api.telegram.org");
    assert.equal(tg.url.pathname, "/bot" + pk.telegram.key + "/sendMessage");
    assert.equal(JSON.parse(tg.body).chat_id, pk.telegram.chat);
    const sc = calls.find((x) => x.url.hostname === "sctapi.ftqq.com");
    assert.equal(sc.url.pathname, "/" + pk.serverchan.key + ".send");
    assert(new URLSearchParams(sc.body).get("title"));
    assert.equal(
      (
        await (
          await guest(
            "/api/lookup",
            { device: "fixture-nas", key: a.wire },
            { Authorization: "Bearer " + a.credential },
          )
        ).json()
      ).allowed,
      false,
      "notification never approves",
    );
    assert.equal(
      (await save("bark", 2, "save", { enabled: false })).status,
      200,
    );
    const test = await save("bark", 3, "test");
    assert.deepEqual(await test.json(), { status: "accepted" });
    assert.equal((await save("bark", 3, "test")).status, 429);
    mode = "failure";
    assert.deepEqual(await (await save("pushplus", 1, "test")).json(), {
      status: "failed",
    });
    mode = "redirect";
    assert.deepEqual(await (await save("serverchan", 1, "test")).json(), {
      status: "failed",
    });
    assert(!calls.some((x) => x.url.host === "example.invalid"));
    assert.equal(calls.length, 7);
    assert.equal((await save("bark", 3, "clear")).status, 200);
    assert.equal((await save("bark", 4, "test")).status, 409);
    const events = JSON.stringify(
      (await db.prepare("SELECT * FROM events WHERE kind='notification'").all())
        .results,
    );
    assert(
      events.includes("pending:accepted") &&
        events.includes("test:failed") &&
        events.includes("cleared"),
    );
    for (const s of [...secretStrings, "never-echo-provider-errors", P])
      assert(!events.includes(s));
  } finally {
    await mf.dispose();
  }
});
test("legacy Bark is one configurable channel; disabling or clearing it never silently reactivates the Worker Secret", async () => {
  const calls = [],
    key = random();
  const { mf, db, owner } = await fixture(key, async (req) => {
    calls.push(JSON.parse(await req.text()));
    return json({ code: 200 });
  });
  try {
    const bark = async () =>
      (await (await owner(path)).json()).channels.find(
        (c) => c.provider === "bark",
      );
    const mutate = (rev, op, extra = {}) =>
      owner(path, { provider: "bark", op, rev, ...extra });
    assert.deepEqual(await bark(), {
      provider: "bark",
      configured: true,
      enabled: true,
      source: "worker",
      barkMode: "official",
      linkOrigin: null,
      rev: 0,
    });
    assert.deepEqual(await (await mutate(0, "test")).json(), {
      status: "accepted",
    });
    assert.equal(calls[0].device_key, key);
    assert.equal((await mutate(0, "save", { enabled: false })).status, 200);
    assert.equal((await bark()).enabled, false);
    const newKey = random();
    await mutate(1, "save", { enabled: true, credentials: { key: newKey } });
    assert.equal((await bark()).source, "settings");
    await db.prepare("UPDATE notification_throttles SET last_at=0").run();
    assert.deepEqual(await (await mutate(2, "test")).json(), {
      status: "accepted",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].device_key, newKey);
    await mutate(2, "clear");
    assert.equal((await bark()).configured, false);
    assert.equal((await mutate(3, "test")).status, 409);
    assert.equal(calls.length, 2);
  } finally {
    await mf.dispose();
  }
});

test("distinct pending requests in the cooldown still appear to the owner; disabled channels do not send after cooldown", async () => {
  const calls = [];
  const { mf, db, owner, guest } = await fixture(null, async (req) => {
    calls.push(new URL(req.url).hostname);
    return json({ code: 200 });
  });
  try {
    const start = await setupActor(db, owner, guest, "-off");
    assert.equal((await guest("/api/request", start.payload)).status, 201);
    const save = (rev, enabled, params = {}) =>
      owner(path, {
        provider: "pushplus",
        rev,
        op: "save",
        enabled,
        ...params,
      });
    await save(0, true, { credentials: { key: random() } });
    const one = await setupActor(db, owner, guest, "-one");
    const two = await setupActor(db, owner, guest, "-two");
    await Promise.all(
      [one, two].map(async (act) =>
        assert.equal((await guest("/api/request", act.payload)).status, 201),
      ),
    );
    await wait(
      async () =>
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM events WHERE detail='pending:accepted'",
            )
            .first()
        ).n === 1,
    );
    assert.equal(
      (
        await db
          .prepare("SELECT count(*) AS n FROM grants WHERE state='pending'")
          .first()
      ).n,
      3,
    );
    await save(1, false);
    await db.prepare("UPDATE notification_throttles SET last_at=0").run();
    const three = await setupActor(db, owner, guest, "-three");
    assert.equal((await guest("/api/request", three.payload)).status, 201);
    // Reload after another legitimate grant. Suppressed notifications do not change grant state.
    const state = await (await owner("/admin/state")).json();
    assert.equal(state.requests.filter((x) => x.state === "pending").length, 4);
    await save(2, true);
    const four = await setupActor(db, owner, guest, "-four");
    assert.equal((await guest("/api/request", four.payload)).status, 201);
    await wait(
      async () =>
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM events WHERE detail='pending:accepted'",
            )
            .first()
        ).n === 2,
    );
    assert.deepEqual(calls, ["www.pushplus.plus", "www.pushplus.plus"]);
  } finally {
    await mf.dispose();
  }
});

test("only a newly admitted matching-code device proposal can trigger one generic notification", async () => {
  const calls = [];
  const { mf, db, owner, guest } = await fixture(null, async (req) => {
    calls.push({ host: new URL(req.url).hostname, body: await req.text() });
    return json({ code: 200 });
  });
  try {
    const key = random(),
      code = random();
    assert.equal(
      (
        await owner(path, {
          provider: "bark",
          rev: 0,
          op: "save",
          credentials: { key },
          enabled: true,
        })
      ).status,
      200,
    );
    assert.equal(
      (await owner("/admin/pair-settings", { enabled: true, code })).status,
      200,
    );
    const makeProof = () => {
      const bytes = randomBytes(32);
      bytes.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 0);
      return bytes.toString("base64url");
    };
    const proposed = {
      device: "private-synthetic-name",
      proof: makeProof(),
      os: "linux",
      arch: "amd64",
    };
    assert.equal(
      (await guest("/api/pair/request", { ...proposed, code: random() }))
        .status,
      403,
    );
    assert.equal(
      (
        await db
          .prepare("SELECT count(*) AS n FROM notification_throttles")
          .first()
      ).n,
      0,
    );
    assert.equal(calls.length, 0);
    const valid = await guest("/api/pair/request", { ...proposed, code });
    assert.equal(valid.status, 201);
    const { id } = await valid.json();
    await wait(() => calls.length === 1);
    assert.equal(calls[0].host, "api.day.app");
    const body = JSON.parse(calls[0].body);
    for (const forbidden of [proposed.device, proposed.proof, code, id, P, O])
      assert(!JSON.stringify(body).includes(forbidden));
    assert.equal(
      (await guest("/api/pair/request", { ...proposed, code })).status,
      200,
    );
    assert.equal(
      (await owner("/admin/pair-decision", { id, decision: "deny" })).status,
      200,
    );
    assert.equal(calls.length, 1);
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM devices").first()).n,
      0,
    );
  } finally {
    await mf.dispose();
  }
});

test("self-hosted Bark: the owner chooses the destination; test and pending send only there, never redirect, leak or fall back", async () => {
  const hits = [],
    key = random(),
    base = "https://bark.owner-fixture.dev:8443/prefix";
  let mode = "ok";
  const { mf, db, owner, guest } = await fixture(null, async (req) => {
    hits.push({
      url: req.url,
      payload: await req.json(),
      redirect: req.redirect,
    });
    if (mode === "redirect")
      return new Response(null, {
        status: 303,
        headers: { Location: "https://api.day.app/push" },
      });
    return mode === "ok"
      ? json({ code: 200 })
      : json({ code: 500, detail: key });
  });
  const settings = async () =>
    (await (await owner(path)).json()).channels.find(
      (c) => c.provider === "bark",
    );
  const change = (rev, op, extra = {}) =>
    owner(path, { provider: "bark", rev, op, ...extra });
  const save = (rev, server, extra = {}) =>
    change(rev, "save", {
      enabled: true,
      barkMode: "custom",
      credentials: { key, server },
      ...extra,
    });
  const clearLimit = () =>
    db.prepare("UPDATE notification_throttles SET last_at=0").run();
  try {
    assert.equal((await settings()).barkMode, "custom");
    for (const server of [
      null,
      "",
      "http://bark.owner.dev",
      "https://api.day.app",
      "https://localhost",
      "https://x.local",
      "https://metadata.google.internal",
      "https://metadata.goog",
      "https://bark.home.arpa",
      "https://127.0.0.1",
      "https://127.1",
      "https://2130706433",
      "https://0x7f000001",
      "https://[::1]",
      "https://10.0.0.1",
      "https://169.254.169.254",
      "https://a@bark.owner.dev",
      "https://bark.owner.dev?token=hidden",
      "https://bark.owner.dev/#frag",
      "https://bark.owner.dev/push",
      "https://bark.owner.dev/" + key,
      "https://bark.owner.dev/a/../b",
      "https://bark.owner.dev:22",
    ])
      assert.equal((await save(0, server)).status, 400);
    assert.equal((await settings()).configured, false);
    const r = await save(0, base + "/");
    assert.equal(r.status, 200);
    const meta = JSON.stringify(await r.json());
    for (const s of [key, base]) assert(!meta.includes(s));
    assert.equal((await settings()).barkMode, "custom");
    assert.equal(hits.length, 0);
    assert.equal(
      (
        await change(1, "save", {
          enabled: true,
          credentials: { key: random() },
        })
      ).status,
      400,
      "old client cannot silently switch to official",
    );
    assert.equal((await change(1, "save", { enabled: true })).status, 200);
    assert.deepEqual(await (await change(2, "test")).json(), {
      status: "accepted",
    });
    const a = await setupActor(db, owner, guest, "-custom");
    assert.equal((await guest("/api/request", a.payload)).status, 201);
    await wait(() => hits.length === 2);
    for (const modeValue of ["redirect", "failure"]) {
      mode = modeValue;
      await clearLimit();
      assert.deepEqual(await (await change(2, "test")).json(), {
        status: "failed",
      });
    }
    assert.equal(hits.length, 4);
    assert(
      hits.every(
        (h) => h.url === base + "/push" && h.payload.device_key === key,
      ),
    );
    assert(!hits.some((h) => h.url.includes(key)));
    const logs = JSON.stringify(
      (await db.prepare("SELECT * FROM events").all()).results,
    );
    const raw = (
      await db
        .prepare(
          "SELECT sealed FROM notification_channels WHERE provider='bark'",
        )
        .first()
    ).sealed;
    for (const s of [key, base]) assert(!logs.includes(s) && !raw.includes(s));
    assert.equal(
      (
        await change(2, "save", {
          enabled: true,
          barkMode: "official",
          credentials: { key: random() },
        })
      ).status,
      200,
    );
    assert.equal((await settings()).barkMode, "official");
  } finally {
    await mf.dispose();
  }
});

test("explicit Bark approval link identifies only the pending record, custom path, no data or implicit permission", async () => {
  const calls = [];
  const { mf, db, owner, guest } = await fixture(null, async (req) => {
    calls.push({
      host: new URL(req.url).hostname,
      data: JSON.parse(await req.text()),
    });
    return json({ code: 200 });
  });
  try {
    const key = random(),
      code = random(),
      canonical = "https://gateway.owner-fixture.dev";
    const body = {
      provider: "bark",
      op: "save",
      rev: 0,
      enabled: true,
      barkMode: "custom",
      credentials: { key, server: "https://bark.owner-fixture.dev" },
    };
    for (const bad of [
      "http://gateway.owner-fixture.dev",
      "https://127.0.0.1",
      "https://evil.local",
      "https://evil.example/redirect",
      "https://user@evil.example",
      "https://gateway.owner-fixture.dev?next=https://evil.example",
      "https://evil.example#grant=anything",
    ]) {
      assert.equal(
        (await owner(path, { ...body, linkOrigin: bad })).status,
        400,
      );
    }
    assert.equal(
      (
        await owner(
          path,
          { ...body, linkOrigin: canonical },
          { "X-AAG-CSRF": "" },
        )
      ).status,
      403,
    );
    assert.equal(
      (await guest(path, { ...body, linkOrigin: canonical })).status,
      401,
    );
    assert.equal(
      (await owner(path, { ...body, linkOrigin: canonical })).status,
      200,
    );
    assert.equal(calls.length, 0);
    assert.equal(
      (await owner("/admin/pair-settings", { enabled: true, code })).status,
      200,
    );
    const bytes = randomBytes(32);
    bytes.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 0);
    const proof = bytes.toString("base64url");
    const p = await guest("/api/pair/request", {
      device: "fixture-pair-device",
      os: "linux",
      arch: "amd64",
      code,
      proof,
    });
    assert.equal(p.status, 201);
    const pair = await p.json();
    await wait(() => calls.length === 1);
    const focus = (kind, id) => "/admin/focus?kind=" + kind + "&id=" + id;
    assert.equal(calls[0].data.url, canonical + P + "#pair=" + pair.id);
    assert.equal(calls[0].host, "bark.owner-fixture.dev");
    for (const s of [code, proof, "fixture-pair-device", O])
      assert(!JSON.stringify(calls[0]).includes(s));
    assert.equal((await guest(focus("pair", pair.id))).status, 401);
    assert.equal((await owner(focus("pair", pair.id))).status, 200);
    assert.equal(
      (await (await owner(focus("pair", pair.id))).json()).record.state,
      "pending",
    );
    assert.equal((await owner("/admin/focus?kind=pair&id=bad")).status, 400);
    assert.equal(
      (await owner("/admin/focus?kind=pair&id=" + pair.id + "&kind=grant"))
        .status,
      400,
    );
    assert.equal((await owner(focus("pair", pair.id), {})).status, 404);
    const pending = await (await owner("/admin/state?pairView=pending")).json();
    assert(pending.pairs.some((x) => x.id === pair.id));
    assert(
      !(await (await owner("/admin/state?pairView=trusted")).json()).pairs.some(
        (x) => x.id === pair.id,
      ),
    );
    assert.equal(
      (await owner("/admin/pair-decision", { id: pair.id, decision: "allow" }))
        .status,
      200,
    );
    assert.equal(
      (await (await owner(focus("pair", pair.id))).json()).record,
      null,
    );
    assert(
      (await (await owner("/admin/state?pairView=trusted")).json()).pairs.some(
        (x) => x.id === pair.id,
      ),
    );
    assert(
      !(await (await owner("/admin/state?pairView=pending")).json()).pairs.some(
        (x) => x.id === pair.id,
      ),
    );
    await db
      .prepare("DELETE FROM notification_throttles WHERE purpose='pending'")
      .run();
    const a = await setupActor(db, owner, guest);
    const g = await guest("/api/request", a.payload);
    assert.equal(g.status, 201);
    const grant = await g.json();
    await wait(() => calls.length === 2);
    assert.equal(calls[1].data.url, canonical + P + "#grant=" + grant.id);
    for (const s of [
      a.credential,
      a.payload.signature,
      a.payload.id,
      "fixture-agent",
      "fixture-nas",
      O,
    ])
      assert(!JSON.stringify(calls[1]).includes(s));
    assert.equal((await guest(focus("grant", grant.id))).status, 401);
    assert.equal(
      (await (await owner(focus("grant", grant.id))).json()).record.state,
      "pending",
    );
    assert.equal(
      (await owner("/admin/decision", { id: grant.id, decision: "deny" }))
        .status,
      200,
    );
    assert.equal(
      (await (await owner(focus("grant", grant.id))).json()).record,
      null,
    );
    // Toggle off without replacing credentials, then test must not expose path.
    assert.equal(
      (
        await owner(path, {
          provider: "bark",
          op: "save",
          rev: 1,
          enabled: true,
          linkOrigin: null,
        })
      ).status,
      200,
    );
    assert.equal(
      (await owner(path, { provider: "bark", op: "test", rev: 2 })).status,
      200,
    );
    assert.equal(calls[2].data.url, undefined);
    assert.equal(calls[2].data.device_key, key);
    assert(!JSON.stringify(await (await owner(path)).json()).includes(key));
  } finally {
    await mf.dispose();
  }
});

test("approval link migration preserves existing channel and notification key, starts opted out", async () => {
  const mf = emulator(random());
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db, (name) => !name.startsWith("0006"));
    await db
      .prepare(
        "INSERT INTO notification_channels(provider,sealed,legacy,enabled,rev) VALUES('bark','old-ciphertext',0,1,8)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO notification_key(id,material) VALUES(1,'existing-test-key')",
      )
      .run();
    await migrate(db, (name) => name.startsWith("0006"));
    assert.deepEqual(
      await db.prepare("SELECT * FROM notification_channels").first(),
      {
        provider: "bark",
        sealed: "old-ciphertext",
        legacy: 0,
        enabled: 1,
        rev: 8,
        link_origin: null,
      },
    );
    assert.equal(
      (await db.prepare("SELECT material FROM notification_key").first())
        .material,
      "existing-test-key",
    );
  } finally {
    await mf.dispose();
  }
});
