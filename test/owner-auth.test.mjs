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

    const setting = { enabled: false };
    assert.equal(
      (await owner("/admin/pair-settings", setting, { "X-AAG-CSRF": "" }))
        .status,
      403,
    );
    assert.equal(
      (await owner("/admin/pair-settings", setting, { "X-AAG-CSRF": token() }))
        .status,
      403,
    );
    assert.equal(
      (
        await owner("/admin/pair-settings", setting, {
          Origin: "https://attacker.example",
        })
      ).status,
      403,
    );
    assert.equal(
      (await owner("/admin/pair-settings", setting, { Origin: "" })).status,
      403,
    );
    assert.equal(
      (await guest("/admin/pair-settings", setting, { Cookie: session.cookie }))
        .status,
      403,
    );
    assert.equal((await owner("/admin/pair-settings", setting)).status, 200);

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

test("five failed attempts per source IP, concurrent reservation, retry, expiry, successful reset and bounded audit", async () => {
  const password = token();
  await withAuthFixture(password, async ({ guest, db }) => {
    const headers = (ip, spoof = "") => ({
      "CF-Connecting-IP": ip,
      ...(spoof ? { "X-Forwarded-For": spoof } : {}),
    });
    const login = (pw, ip, spoof) =>
      guest("/auth/login", { password: pw }, headers(ip, spoof));
    const ip = "192.0.2.41",
      second = "192.0.2.42";
    await sessionFrom(await login(password, ip), 200);
    for (let i = 0; i < 4; i++) {
      const r = await login(token(), ip);
      assert.equal(r.status, 401);
      assert.deepEqual(await r.json(), { error: "invalid credentials" });
      assert(!r.headers.has("set-cookie"));
    }
    // Correct password before lock resets this source, including first login.
    await sessionFrom(await login(password, ip), 200);
    const results = await Promise.all(
      Array.from({ length: 9 }, (_, i) =>
        login(token(), ip, "198.51.100." + i),
      ),
    );
    assert.equal(results.filter((r) => r.status === 401).length, 5);
    assert.equal(results.filter((r) => r.status === 429).length, 4);
    for (const r of results.filter((r) => r.status === 429)) {
      const delay = Number(r.headers.get("Retry-After"));
      assert(Number.isInteger(delay) && delay >= 1 && delay <= 900);
      assert(!r.headers.has("set-cookie"));
      assert.deepEqual(await r.json(), {
        error: "too many attempts; try again later",
      });
    }
    assert.equal((await login(password, ip)).status, 429);
    // A locked source cannot deny another IP (and XFF is not trusted).
    await sessionFrom(await login(password, second), 200);
    const record = await db
      .prepare(
        "SELECT started,count FROM owner_attempts WHERE bucket LIKE 'login:v2:source:%'",
      )
      .all();
    assert.equal(record.results.length, 1);
    assert.equal(record.results[0].count, 5);
    const before = record.results[0].started;
    assert.equal((await login(token(), ip)).status, 429);
    assert.equal(
      (
        await db
          .prepare(
            "SELECT started FROM owner_attempts WHERE bucket LIKE 'login:v2:source:%'",
          )
          .first()
      ).started,
      before,
    );
    await db
      .prepare(
        "UPDATE owner_attempts SET started=unixepoch()-901 WHERE bucket LIKE 'login:v2:source:%'",
      )
      .run();
    await sessionFrom(await login(password, ip), 200);
    // Changing IPv6 suffix or equivalent notation does not bypass the /64.
    for (const source of [
      "2001:db8:abcd:1234::1",
      "2001:DB8:ABCD:1234:0:0:0:2",
      "2001:db8:abcd:1234::3",
      "2001:db8:abcd:1234::4",
      "2001:db8:abcd:1234::5",
    ])
      assert.equal((await login(token(), source)).status, 401);
    assert.equal(
      (await login(password, "2001:db8:abcd:1234::999")).status,
      429,
    );
    await sessionFrom(await login(password, "2001:db8:abcd:1235::1"), 200);
    const events = (
      await db
        .prepare(
          "SELECT detail,count(*) AS n FROM events WHERE detail IN ('login-failed','login-throttled') GROUP BY detail",
        )
        .all()
    ).results;
    assert.deepEqual(
      events.sort((a, b) => a.detail.localeCompare(b.detail)),
      [
        { detail: "login-failed", n: 1 },
        { detail: "login-throttled", n: 1 },
      ],
    );
    const serialized = JSON.stringify(
      (await db.prepare("SELECT * FROM owner_attempts").all()).results,
    );
    assert(
      !serialized.includes(ip) &&
        !serialized.includes("2001:db8") &&
        !serialized.includes(password),
    );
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
