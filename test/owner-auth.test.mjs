import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  emulator,
  migrate,
  browser,
  sessionFrom,
  options,
} from "./fixture.mjs";
const ORIGIN = "https://fixture.example";
const token = () => randomBytes(32).toString("base64url");

async function withAuthFixture(password, fn, extra) {
  const mf = emulator(password, extra);
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const bind = mf.dispatchFetch.bind(mf);
    const guest = browser(bind, ORIGIN);
    const client = (session) => browser(bind, ORIGIN, session);
    return await fn({ mf, db, guest, client });
  } finally {
    await mf.dispose();
  }
}
const challenge = { agent: "test", device: "demo", action: "login" };

test("missing ADMIN_PASSWORD cannot log in; obsolete OWNER_TOKEN and setup endpoint cannot initialize anything", async () => {
  const legacy = token();
  for (const pw of [null, "short"]) {
    await withAuthFixture(
      pw,
      async ({ db, guest }) => {
        const initial = await (await guest("/auth/status")).json();
        assert.equal(initial.configured, false);
        assert.equal(initial.authenticated, false);
        const denied = await guest("/auth/login", { password: legacy });
        assert.equal(denied.status, 503);
        assert.equal((await guest("/api/challenge", challenge)).status, 503);
        assert(!denied.headers.get("set-cookie"));
        assert.equal(
          (
            await guest("/admin/state", undefined, {
              Authorization: "Bearer " + legacy,
            })
          ).status,
          401,
        );
        const setup = await guest("/auth/setup", {
          username: "fixture-owner",
          code: legacy,
          password: legacy,
        });
        assert([404, 405].includes(setup.status));
        assert.equal(
          (await db.prepare("SELECT count(*) AS n FROM server_keys").first()).n,
          0,
        );
      },
      { OWNER_TOKEN: { type: "text", value: legacy } },
    );
  }
});

test("password-only login, atomic server keys, Secure cookie, CSRF, revocation and expiry", async () => {
  const password = token();
  await withAuthFixture(password, async ({ db, guest, client }) => {
    const initial = await (await guest("/auth/status")).json();
    assert.equal(initial.configured, true);
    assert.equal(initial.authenticated, false);
    assert.equal((await guest("/admin/state")).status, 401);
    assert.equal(
      (
        await guest("/admin/state", undefined, {
          Authorization: "Bearer " + password,
        })
      ).status,
      401,
    );
    assert.equal((await guest("/api/challenge", challenge)).status, 503);
    assert.equal(
      (await guest("/auth/login", { password: token() })).status,
      401,
    );
    assert.equal(
      (
        await guest(
          "/auth/login",
          { password },
          { Origin: "https://elsewhere.example" },
        )
      ).status,
      403,
    );
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM server_keys").first()).n,
      0,
    );

    // Concurrent legal first logins must create exactly one stable set of server keys.
    const pair = await Promise.all([
      guest("/auth/login", { password }),
      guest("/auth/login", { password }),
    ]);
    const [session, second] = await Promise.all(
      pair.map((r) => sessionFrom(r, 200)),
    );
    assert.notEqual(session.cookie, second.cookie);
    const keys = (
      await db
        .prepare("SELECT id,challenge_key,session_key FROM server_keys")
        .all()
    ).results;
    assert.equal(keys.length, 1);
    assert.equal(keys[0].id, 1);
    for (const k of [keys[0].challenge_key, keys[0].session_key])
      assert.match(k, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(keys[0].challenge_key, keys[0].session_key);
    assert.equal((await guest("/api/challenge", challenge)).status, 200);
    const owner = client(session);
    const current = await (await owner("/auth/status")).json();
    assert.equal(current.configured, true);
    assert.equal(current.authenticated, true);
    assert.equal(current.csrf, session.csrf);
    assert.equal((await owner("/admin/state")).status, 200);
    assert.equal(
      (await guest("/admin/state", undefined, { Cookie: session.cookie }))
        .status,
      200,
    );

    const device = { id: "csrf-check" };
    assert.equal(
      (await owner("/admin/device", device, { "X-AAG-CSRF": "" })).status,
      403,
    );
    assert.equal(
      (await owner("/admin/device", device, { "X-AAG-CSRF": token() })).status,
      403,
    );
    assert.equal(
      (
        await owner("/admin/device", device, {
          Origin: "https://attacker.example",
        })
      ).status,
      403,
    );
    assert.equal(
      (await owner("/admin/device", device, { Origin: "" })).status,
      403,
    );
    assert.equal(
      (await guest("/admin/device", device, { Cookie: session.cookie })).status,
      403,
    );
    assert.equal((await owner("/admin/device", device)).status, 201);

    assert.equal(
      (await owner("/auth/logout", {}, { "X-AAG-CSRF": token() })).status,
      403,
    );
    assert.equal((await owner("/admin/state")).status, 200);
    assert.equal((await owner("/auth/logout", {})).status, 200);
    assert.equal((await owner("/admin/state")).status, 401);
    const expired = await (await owner("/auth/status")).json();
    assert.equal(expired.configured, true);
    assert.equal(expired.authenticated, false);
    const fresh = await sessionFrom(
      await guest("/auth/login", { password }),
      200,
    );
    assert.notEqual(fresh.cookie, session.cookie);
    assert.notEqual(fresh.csrf, session.csrf);
    assert.deepEqual(
      (
        await db
          .prepare("SELECT id,challenge_key,session_key FROM server_keys")
          .all()
      ).results,
      keys,
    );
    assert.equal((await client(fresh)("/admin/state")).status, 200);
    assert.equal((await owner("/admin/state")).status, 401);
    await db
      .prepare(
        "UPDATE owner_sessions SET created=unixepoch()-43201,expires=unixepoch()-1",
      )
      .run();
    assert.equal((await client(fresh)("/admin/state")).status, 401);
    assert.equal(
      (await client(second)("/auth/status").then((r) => r.json()))
        .authenticated,
      false,
    );

    // All fixture data is synthetic; verify no raw authentication secrets persist.
    const tables = (
      await db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
    ).results
      .map((x) => x.name)
      .filter((n) => !n.startsWith("_cf_"));
    const data = [];
    for (const name of tables) {
      assert.match(name, /^[a-z][a-z0-9_]*$/);
      data.push((await db.prepare("SELECT * FROM " + name).all()).results);
    }
    const serialized = JSON.stringify(data);
    for (const raw of [
      password,
      fresh.cookie.split("=")[1],
      session.cookie.split("=")[1],
      second.cookie.split("=")[1],
      fresh.csrf,
      session.csrf,
      second.csrf,
    ])
      assert(
        !serialized.includes(raw),
        "database must not retain raw authentication secrets",
      );
  });
});

test("password replacement invalidates existing session generations", async () => {
  const pw = token(),
    next = token();
  await withAuthFixture(pw, async ({ mf, db, guest, client }) => {
    const original = await sessionFrom(
      await guest("/auth/login", { password: pw }),
      200,
    );
    assert.equal((await client(original)("/admin/state")).status, 200);
    const keys = await db
      .prepare("SELECT challenge_key,session_key FROM server_keys")
      .first();
    // Reload the Worker with a changed env while keeping the in-memory D1 binding.
    await mf.setOptions(options(next));
    const persisted = await mf.getD1Database("DB");
    assert.deepEqual(
      await persisted
        .prepare("SELECT challenge_key,session_key FROM server_keys")
        .first(),
      keys,
    );
    assert.equal((await client(original)("/admin/state")).status, 401);
    assert.equal((await guest("/auth/login", { password: pw })).status, 401);
    const fresh = await sessionFrom(
      await guest("/auth/login", { password: next }),
      200,
    );
    assert.equal((await client(fresh)("/admin/state")).status, 200);
    assert.equal((await client(original)("/admin/state")).status, 401);
  });
});

test("repeated invalid password submissions are throttled", async () => {
  const password = token();
  await withAuthFixture(password, async ({ guest }) => {
    await sessionFrom(await guest("/auth/login", { password }), 200);
    let limit = false;
    for (let i = 0; i < 50; i++) {
      const r = await guest("/auth/login", {
        password: "test-only-wrong-" + i,
      });
      if (r.status === 429) {
        limit = true;
        assert.equal(i, 8);
        break;
      }
      assert.equal(r.status, 401);
      assert(!r.headers.get("set-cookie"));
    }
    assert(limit, "bounded retries must trigger rate limiting");
  });
});

test("logout all invalidates every live owner session", async () => {
  const pw = token();
  await withAuthFixture(pw, async ({ guest, client }) => {
    const a = await sessionFrom(
      await guest("/auth/login", { password: pw }),
      200,
    );
    const b = await sessionFrom(
      await guest("/auth/login", { password: pw }),
      200,
    );
    assert.equal((await client(a)("/admin/state")).status, 200);
    assert.equal((await client(b)("/admin/state")).status, 200);
    assert.equal(
      (await client(a)("/auth/logout-all", {}, { "X-AAG-CSRF": token() }))
        .status,
      403,
    );
    assert.equal((await client(a)("/auth/logout-all", {})).status, 200);
    assert.equal((await client(a)("/admin/state")).status, 401);
    assert.equal((await client(b)("/admin/state")).status, 401);
    const fresh = await sessionFrom(
      await guest("/auth/login", { password: pw }),
      200,
    );
    assert.equal((await client(fresh)("/admin/state")).status, 200);
  });
});
