import { test } from "node:test";
import assert from "node:assert/strict";
import {
  randomBytes,
  createHash,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { emulator, migrate, loginOwner, browser, options } from "./fixture.mjs";
import {
  pendingDeviceLimit,
  auditLogLimit,
  auditRetentionDays,
} from "../worker/limits.mjs";
import worker from "../worker/index.js";

const origin = "https://fixture.example";
const rnd = () => randomBytes(32).toString("base64url");
const time = () => Math.floor(Date.now() / 1000);
const proof = (delta = 0) => {
  const value = randomBytes(32);
  value.writeBigUInt64BE(BigInt(time() + delta), 0);
  return value.toString("base64url");
};
const fp = (value, base = origin) =>
  createHash("sha256")
    .update("aag/device-pair/1\0" + base + "\0" + value)
    .digest("hex");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const setting = (key, value) => ({
  [key]: { type: "text", value: String(value) },
});
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
async function fixture(fn, extra = {}) {
  const password = rnd(),
    mf = emulator(password, extra);
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const get = mf.dispatchFetch.bind(mf);
    const session = await loginOwner(get, origin, password);
    const owner = browser(get, origin, session);
    const guest = browser(get, origin);
    const post = async (path, body, ip = "192.0.2.1", credential) => {
      const r = await get(origin + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": ip,
          ...(credential ? { Authorization: "Bearer " + credential } : {}),
        },
        body: JSON.stringify(body),
      });
      return {
        status: r.status,
        headers: r.headers,
        body: r.status === 204 ? null : await r.json(),
      };
    };
    const code = rnd();
    const setCode = async (value = code) => {
      const r = await owner("/admin/pair-settings", {
        enabled: true,
        code: value,
      });
      assert.equal(r.status, 200);
      return r.json();
    };
    const request = (device, identity, value = code, ip = "192.0.2.1") =>
      post(
        "/api/pair/request",
        { device, proof: identity, os: "linux", arch: "amd64", code: value },
        ip,
      );
    const poll = (identity, id = fp(identity)) =>
      post("/api/pair/poll", { id, proof: identity });
    const decide = async (id, decision, expected = 200) =>
      assert.equal(
        (await owner("/admin/pair-decision", { id, decision })).status,
        expected,
      );
    const state = async (path = "/admin/state") => {
      const r = await owner(path);
      assert.equal(r.status, 200);
      return r.json();
    };
    await fn({
      mf,
      db,
      get,
      owner,
      guest,
      password,
      session,
      code,
      setCode,
      request,
      poll,
      decide,
      state,
      post,
    });
  } finally {
    await mf.dispose();
  }
}
test("default closed reusable matching code; actual device trust is separate from operation approval, proof-bound one receipt", async () => {
  await fixture(
    async ({
      mf,
      db,
      get,
      owner,
      guest,
      code,
      setCode,
      request,
      poll,
      decide,
      state,
      post,
    }) => {
      const a = proof(),
        aid = fp(a);
      assert.deepEqual((await state()).pairing, {
        enabled: false,
        updated: null,
      });
      assert.equal((await request("test-device", a)).status, 403);
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM device_pairs").first()).n,
        0,
      );
      assert.equal(
        (await guest("/admin/pair-settings", { enabled: true, code })).status,
        401,
      );
      assert.equal(
        (
          await owner(
            "/admin/pair-settings",
            { enabled: true, code },
            { "X-AAG-CSRF": "" },
          )
        ).status,
        403,
      );
      assert.equal(
        (await owner("/admin/pair-settings", { enabled: true, code: "short" }))
          .status,
        400,
      );
      const configured = await setCode();
      assert(configured.enabled && Number.isInteger(configured.updated));
      assert.deepEqual(Object.keys(configured).sort(), ["enabled", "updated"]);
      assert.equal((await request("test-device", proof(), rnd())).status, 403);
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM device_pairs").first()).n,
        0,
      );
      const one = await request("test-device", a);
      assert.equal(one.status, 201);
      assert.deepEqual(one.body, {
        id: aid,
        device: "test-device",
        state: "pending",
        expires: one.body.expires,
      });
      assert(one.body.expires > time());
      assert.equal(
        (await request("test-device", a, "irrelevant retry")).status,
        200,
      );
      assert.equal((await request("different-name", a)).status, 409);
      assert.equal((await poll(proof(), aid)).status, 403);
      assert.equal((await poll(a)).body.state, "pending");
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM devices").first()).n,
        0,
      );
      const ownerState = await state();
      assert.equal(ownerState.pairs[0].id, aid);
      assert.equal(ownerState.pairs[0].state, "pending");
      assert(!JSON.stringify(ownerState).includes(code));
      assert(!JSON.stringify(ownerState).includes(a));
      assert.equal(
        (await guest("/admin/pair-decision", { id: aid, decision: "allow" }))
          .status,
        401,
      );
      assert.equal(
        (
          await owner(
            "/admin/pair-decision",
            { id: aid, decision: "allow" },
            { "X-AAG-CSRF": "bad" },
          )
        ).status,
        403,
      );
      await decide(aid, "allow");
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM devices").first()).n,
        0,
      );
      const receipts = await Promise.all(
        Array.from({ length: 4 }, () => poll(a)),
      );
      assert(
        receipts.every(
          (r) => r.status === 200 && r.body.state === "registered",
        ),
      );
      const credential = receipts[0].body.credential;
      assert.match(credential, /^[A-Za-z0-9_-]{43}$/);
      assert(receipts.every((r) => r.body.credential === credential));
      assert.notEqual(credential, a);
      assert.notEqual(credential, code);
      const device = await query(
        db,
        "SELECT id,cred_hash,enabled FROM devices",
      ).first();
      assert.deepEqual(device, {
        id: "test-device",
        cred_hash: sha(credential),
        enabled: 1,
      });
      const identity = generateKeyPairSync("ed25519");
      const wire = Buffer.concat([
        Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
        Buffer.from(
          identity.publicKey.export({ format: "jwk" }).x,
          "base64url",
        ),
      ]).toString("base64");
      assert.equal(
        (await owner("/admin/agent", { id: "dot", pub: "ssh-ed25519 " + wire }))
          .status,
        201,
      );
      const lookup = () =>
        post(
          "/api/lookup",
          { device: "test-device", key: wire },
          "192.0.2.2",
          credential,
        );
      assert.equal((await lookup()).body.allowed, false);
      assert.equal(
        (
          await post(
            "/api/lookup",
            { device: "test-device", key: wire },
            "192.0.2.2",
            a,
          )
        ).status,
        403,
      );
      const challenge = await post("/api/challenge", {
        agent: "dot",
        device: "test-device",
        action: "login",
      });
      const grant = await post("/api/request", {
        id: challenge.body.id,
        signature: sign(
          null,
          Buffer.from(challenge.body.message),
          identity.privateKey,
        ).toString("base64"),
      });
      assert.equal(grant.status, 201);
      assert.equal((await lookup()).body.allowed, false);
      assert.equal(
        (
          await owner("/admin/decision", {
            id: grant.body.id,
            decision: "allow",
          })
        ).status,
        200,
      );
      assert.equal((await lookup()).body.allowed, true);
      const b = proof(),
        c = proof();
      assert.equal(
        (await request("same-name", b, code, "192.0.2.2")).status,
        201,
      );
      assert.equal(
        (await request("same-name", c, code, "192.0.2.3")).status,
        201,
      );
      await decide(fp(b), "allow");
      await decide(fp(c), "allow", 409);
      // Rotating closes every unclaimed request, not any active device or grant.
      const next = rnd();
      await setCode(next);
      assert.equal((await poll(b)).body.state, "revoked");
      assert.equal((await poll(c)).body.state, "revoked");
      assert.equal((await lookup()).body.allowed, true);
      assert.equal(
        (await request("fresh", proof(), code, "192.0.2.4")).status,
        403,
      );
      const conflict = await request("test-device", proof(), next, "192.0.2.4");
      assert.equal(conflict.body.state, "conflict");
      assert(!conflict.body.credential);
      assert.equal(
        (await owner("/admin/device-remove", { id: "test-device" })).status,
        409,
      );
      assert.equal(
        (
          await owner("/admin/enable", {
            kind: "device",
            id: "test-device",
            enabled: false,
          })
        ).status,
        200,
      );
      assert.equal((await poll(a)).body.state, "revoked");
      assert.equal((await lookup()).status, 403);
      assert.equal(
        (await owner("/admin/device-remove", { id: "test-device" })).status,
        200,
      );
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM devices").first()).n,
        0,
      );
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM grants").first()).n,
        0,
      );
      assert(
        (await state()).audit.some(
          (e) => e.kind === "device" && e.detail === "removed",
        ),
      );
      const newId = proof();
      assert.equal(
        (await request("test-device", newId, next, "192.0.2.5")).status,
        201,
      );
      await decide(fp(newId), "allow");
      const newReceipt = await poll(newId);
      assert.notEqual(newReceipt.body.credential, credential);
      assert.equal(
        (await owner("/admin/pair-settings", { enabled: false })).status,
        200,
      );
      assert.equal(
        (await request("closed", proof(), next, "192.0.2.6")).status,
        403,
      );
      // No raw code, proof, or device bearer persists in any pairing record.
      const persisted = JSON.stringify(
        await Promise.all(
          [
            "device_pairs",
            "pair_join_config",
            "pair_limits",
            "devices",
            "events",
          ].map((name) => query(db, "SELECT * FROM " + name).all()),
        ),
      );
      for (const sensitive of [
        a,
        b,
        c,
        newId,
        code,
        next,
        credential,
        newReceipt.body.credential,
      ])
        assert(!persisted.includes(sensitive));
    },
  );
});

test("wrong code and randomized sources cannot create device/pair rows or unbounded limiter state", async () => {
  await fixture(async ({ db, setCode, request, code }) => {
    await setCode();
    const wrong = await Promise.all(
      Array.from({ length: 8 }, () =>
        request("wrong", proof(), rnd(), "192.0.2.10"),
      ),
    );
    assert.equal(wrong.filter((x) => x.status === 403).length, 5);
    assert.equal(wrong.filter((x) => x.status === 429).length, 3);
    const distributed = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        request("wrong", proof(), rnd(), "198.51.100." + (i + 1)),
      ),
    );
    assert.equal(distributed.filter((x) => x.status === 403).length, 15);
    assert.equal(distributed.filter((x) => x.status === 429).length, 15);
    assert.equal(
      (await query(db, "SELECT count(*) AS n FROM devices").first()).n,
      0,
    );
    assert.equal(
      (await query(db, "SELECT count(*) AS n FROM device_pairs").first()).n,
      0,
    );
    assert(
      (await query(db, "SELECT count(*) AS n FROM pair_limits").first()).n <=
        17,
    );
    assert.equal(
      (await request("correct", proof(), code, "203.0.113.1")).status,
      429,
    );
    await query(db, "UPDATE pair_limits SET started=unixepoch()-901").run();
    assert.equal(
      (await request("correct", proof(), code, "203.0.113.1")).status,
      201,
    );
  });
});

test("atomic FIFO pending limit, approved preserved, evicted proofs cannot be reused, lowering runtime limit and expiry", async () => {
  await fixture(
    async ({
      mf,
      db,
      password,
      setCode,
      request,
      poll,
      decide,
      code,
      state,
    }) => {
      await setCode();
      const trusted = proof();
      await request("approved", trusted, code, "192.0.2.1");
      await decide(fp(trusted), "allow");
      const p1 = proof(),
        p2 = proof(),
        p3 = proof();
      assert.equal((await request("one", p1, code, "192.0.2.2")).status, 201);
      assert.equal((await request("two", p2, code, "192.0.2.3")).status, 201);
      const original = await query(
        db,
        "SELECT rowid,created,until FROM device_pairs WHERE id=?",
        fp(p1),
      ).first();
      assert.equal((await request("one", p1, code, "192.0.2.4")).status, 200);
      assert.deepEqual(
        await query(
          db,
          "SELECT rowid,created,until FROM device_pairs WHERE id=?",
          fp(p1),
        ).first(),
        original,
      );
      assert.equal((await request("three", p3, code, "192.0.2.4")).status, 201);
      assert.equal((await poll(p1)).body.state, "revoked");
      assert.equal(
        (await request("one", p1, code, "192.0.2.4")).body.state,
        "revoked",
      );
      await decide(fp(p1), "allow", 409);
      assert.equal(
        (
          await query(
            db,
            "SELECT count(*) AS n FROM device_pairs WHERE id=?",
            fp(p1),
          ).first()
        ).n,
        0,
      );
      const tomb = await query(
        db,
        "SELECT until FROM pair_tombstones WHERE id=?",
        fp(p1),
      ).first();
      assert(tomb.until >= time() + 650);
      const fresh = Array.from({ length: 5 }, () => proof());
      await Promise.all(
        fresh.map((p, i) =>
          request("race-" + i, p, code, "198.51.100." + (10 + i)),
        ),
      );
      const pending = await query(
        db,
        "SELECT id FROM device_pairs WHERE state='pending' AND until>unixepoch() ORDER BY rowid",
      ).all();
      assert.equal(pending.results.length, 2);
      assert.equal(
        (
          await query(
            db,
            "SELECT state FROM device_pairs WHERE id=?",
            fp(trusted),
          ).first()
        ).state,
        "approved",
      );
      assert.equal((await poll(trusted)).body.state, "registered");
      await mf.setOptions(
        options(password, setting("PENDING_DEVICE_LIMIT", 1)),
      );
      const postReloadDB = await mf.getD1Database("DB");
      const snapshot = await state();
      assert.equal(snapshot.counts.pendingPairs, 1);
      assert.equal(snapshot.counts.devices, 1);
      assert.equal(snapshot.limits.pendingDevices, 1);
      const ancient = proof(-601);
      const expired = await request("ancient", ancient, code, "203.0.113.8");
      assert.equal(expired.body.state, "expired");
      assert.equal(
        (
          await query(
            postReloadDB,
            "SELECT count(*) AS n FROM device_pairs WHERE id=?",
            fp(ancient),
          ).first()
        ).n,
        0,
      );
      const survivor = (
        await query(
          postReloadDB,
          "SELECT id FROM device_pairs WHERE state='pending'",
        ).first()
      ).id;
      await query(
        postReloadDB,
        "UPDATE device_pairs SET until=unixepoch()-1 WHERE id=?",
        survivor,
      ).run();
      await decide(survivor, "allow", 409);
      const final = await state();
      assert.equal(final.counts.pendingPairs, 0);
    },
    setting("PENDING_DEVICE_LIMIT", 2),
  );
});

test("scheduled retention keeps trusted devices/live grants and newest bounded time-window audit; invalid limits use defaults", async () => {
  assert.equal(pendingDeviceLimit({ PENDING_DEVICE_LIMIT: "0" }), 100);
  assert.equal(pendingDeviceLimit({ PENDING_DEVICE_LIMIT: "10001" }), 100);
  assert.equal(pendingDeviceLimit({ PENDING_DEVICE_LIMIT: "3x" }), 100);
  assert.equal(auditLogLimit({ AUDIT_LOG_LIMIT: "-1" }), 10000);
  assert.equal(auditRetentionDays({ AUDIT_LOG_RETENTION_DAYS: "bad" }), 30);
  await fixture(async ({ db, session }) => {
    const old = time() - 8 * 86400;
    await query(
      db,
      "INSERT INTO agents(id,pub) VALUES('fixture-agent','fixture')",
    ).run();
    await query(
      db,
      "INSERT INTO devices(id,cred_hash) VALUES('trusted-old',?)",
      sha(rnd()),
    ).run();
    const rootId = sha("old-child"),
      loginId = sha("old-parent"),
      liveId = sha("live");
    await query(
      db,
      "INSERT INTO grants(id,agent,device,action,state,created,until) VALUES(?,'fixture-agent','trusted-old','login','revoked',?,?)",
      loginId,
      old,
      old,
    ).run();
    await query(
      db,
      "INSERT INTO grants(id,agent,device,action,state,created,until,parent) VALUES(?,'fixture-agent','trusted-old','root-status','consumed',?,?,?)",
      rootId,
      old,
      old,
      loginId,
    ).run();
    await query(
      db,
      "INSERT INTO grants(id,agent,device,action,state,created,until) VALUES(?,'fixture-agent','trusted-old','login','allowed',unixepoch(),unixepoch()+300)",
      liveId,
    ).run();
    await query(
      db,
      "INSERT INTO owner_sessions(token_hash,generation,created,expires) VALUES('expired-fixture','fixture',?,?)",
      old,
      old,
    ).run();
    await query(
      db,
      "INSERT INTO owner_attempts(bucket,started,count) VALUES('stale-owner',?,1)",
      old,
    ).run();
    await query(
      db,
      "INSERT INTO pair_limits(bucket,started,count,last) VALUES('stale-pair',?,1,'fixture')",
      old,
    ).run();
    await query(
      db,
      "INSERT INTO pair_tombstones(id,origin,device,until) VALUES(?,?,?,?)",
      sha("old-tomb"),
      origin,
      "old-tomb",
      old,
    ).run();
    await query(
      db,
      "INSERT INTO device_pairs(id,origin,generation,instance,device,os,arch,state,created,until) VALUES(?,?,?,?,?,'linux','amd64','denied',?,?)",
      sha("old-pair"),
      origin,
      "g",
      "i",
      "old-pair",
      old,
      old,
    ).run();
    // Synthetic audit only: seed out-of-order timestamps to ensure a high-seq old
    // record cannot displace a valid record within the retention period.
    await query(db, "DELETE FROM events").run();
    for (let i = 0; i < 12; i++)
      await query(
        db,
        "INSERT INTO events(at,kind,subject,detail) VALUES(?, 'fixture','fixture',?)",
        time(),
        String(i),
      ).run();
    await query(
      db,
      "INSERT INTO events(at,kind,subject,detail) VALUES(?, 'fixture','fixture','old-high-seq')",
      time() - 31 * 86400,
    ).run();
    await assert.rejects(
      query(
        db,
        "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'fixture','fixture',?)",
        "x".repeat(257),
      ).run(),
    );
    const promises = [];
    await worker.scheduled(
      {},
      {
        DB: db,
        PENDING_DEVICE_LIMIT: "3",
        AUDIT_LOG_LIMIT: "5",
        AUDIT_LOG_RETENTION_DAYS: "30",
      },
      { waitUntil: (p) => promises.push(p) },
    );
    await Promise.all(promises);
    assert.deepEqual(
      (await query(db, "SELECT id FROM devices ORDER BY id").all()).results,
      [{ id: "trusted-old" }],
    );
    assert.deepEqual((await query(db, "SELECT id FROM grants").all()).results, [
      { id: liveId },
    ]);
    assert.equal(
      (await query(db, "SELECT count(*) AS n FROM owner_sessions").first()).n,
      1,
    );
    for (const table of [
      "pair_limits",
      "pair_tombstones",
      "device_pairs",
      "owner_attempts",
    ])
      assert.equal(
        (await query(db, "SELECT count(*) AS n FROM " + table).first()).n,
        0,
      );
    const events = (
      await query(db, "SELECT detail FROM events ORDER BY seq").all()
    ).results;
    assert.deepEqual(
      events.map((e) => e.detail),
      ["7", "8", "9", "10", "11"],
    );
  });
});

test("retired manual device creation and outstanding legacy code cannot enroll a device; trusted identities remain", async () => {
  await fixture(async ({ db, owner, guest, state }) => {
    const key = rnd(),
      old = rnd();
    await query(
      db,
      "INSERT INTO devices(id,cred_hash) VALUES(?,?)",
      "trusted-device",
      sha(key),
    ).run();
    assert.equal(
      (await owner("/admin/device", { id: "manual-new" })).status,
      404,
    );
    assert.equal(
      (
        await guest("/api/enroll", {
          device: "old-invite",
          token: old,
          credential: rnd(),
        })
      ).status,
      404,
    );
    const view = await state("/admin/state?devices=enrolled");
    assert.equal(view.counts.devices, 1);
    assert.deepEqual(
      view.devices.map((d) => d.id),
      ["trusted-device"],
    );
    assert.equal(
      (
        await query(
          db,
          "SELECT cred_hash FROM devices WHERE id='trusted-device'",
        ).first()
      ).cred_hash,
      sha(key),
    );
    assert.equal(
      await query(db, "SELECT id FROM devices WHERE id='manual-new'").first(),
      null,
    );
  });
});

test("forward migration on an existing v0.2.0 DB removes only obsolete registration data, preserves device/grant/session/pairing/audit rows", async () => {
  const mf = emulator(rnd());
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db, (name) => !name.startsWith("0005"));
    const on = sha(rnd()),
      off = sha(rnd()),
      event = sha(rnd());
    await query(
      db,
      "INSERT INTO devices(id,enroll_hash,enroll_until,cred_hash,enabled) VALUES('live',?,9999999999,?,1),('disabled',NULL,0,?,0),('orphan',?,9999999999,NULL,1)",
      sha(rnd()),
      on,
      off,
      sha(rnd()),
    ).run();
    await query(
      db,
      "INSERT INTO agents(id,pub) VALUES('fixture','public')",
    ).run();
    await query(
      db,
      "INSERT INTO grants(id,agent,device,action,state,created,until) VALUES('permit','fixture','live','login','allowed',unixepoch(),unixepoch()+100)",
    ).run();
    await query(
      db,
      "INSERT INTO owner_sessions(token_hash,generation,created,expires) VALUES('session','fixture',unixepoch(),unixepoch()+300)",
    ).run();
    await query(
      db,
      "INSERT INTO device_pairs(id,origin,generation,instance,device,os,arch,state,created,until) VALUES('pending','https://fixture.example','g','i','waiting','linux','amd64','pending',unixepoch(),unixepoch()+900)",
    ).run();
    await query(
      db,
      "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'fixture','migration',?)",
      event,
    ).run();
    const kept = async () =>
      Object.fromEntries(
        await Promise.all(
          ["grants", "owner_sessions", "device_pairs", "events", "agents"].map(
            async (table) => [
              table,
              (
                await db
                  .prepare("SELECT * FROM " + table + " ORDER BY rowid")
                  .all()
              ).results,
            ],
          ),
        ),
      );
    const before = await kept();
    await migrate(db, (name) => name.startsWith("0005"));
    assert.deepEqual(
      (
        await db
          .prepare("SELECT id, cred_hash, enabled FROM devices ORDER BY id")
          .all()
      ).results,
      [
        { id: "disabled", cred_hash: off, enabled: 0 },
        { id: "live", cred_hash: on, enabled: 1 },
      ],
    );
    assert.deepEqual(await kept(), before);
    assert.deepEqual(
      (await db.prepare("PRAGMA table_info(devices)").all()).results.map(
        (x) => x.name,
      ),
      ["id", "cred_hash", "enabled"],
    );
    assert.deepEqual(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
      [],
    );
  } finally {
    await mf.dispose();
  }
});
