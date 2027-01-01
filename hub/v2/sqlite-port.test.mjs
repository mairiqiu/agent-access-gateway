// Portability proof, not a native HTTP server. SQLite adapter lives only in tests.
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Hub } from "./core.mjs";
import { rand } from "./protocol.mjs";
test("same Hub SQL + domain run on ordinary SQLite, retention is both time and count", async (t) => {
  const s = new DatabaseSync(":memory:");
  t.after(() => s.close());
  s.exec(readFileSync("hub/v2/schema.sql", "utf8"));
  const port = {
    one: async (q, ...a) => s.prepare(q).get(...a) || null,
    all: async (q, ...a) => s.prepare(q).all(...a),
    run: async (q, ...a) => s.prepare(q).run(...a).changes,
    batch: async (ops) => {
      s.exec("BEGIN IMMEDIATE");
      try {
        for (const o of ops) s.prepare(o.sql).run(...o.args);
        s.exec("COMMIT");
      } catch (err) {
        s.exec("ROLLBACK");
        throw err;
      }
    },
  };
  let now = Date.now();
  const hub = new Hub(port, {
    clock: () => now,
    signer: null,
    pairKey: "fixture-not-secret",
    pendingCap: 2,
    auditDays: 1,
    auditCap: 3,
    pairHours: 1,
  });
  await hub.limits();
  for (let i = 0; i < 6; i++)
    s.prepare(
      "INSERT INTO events(at,kind,subject,detail) VALUES(?, 'owner','fixture','checked')",
    ).run(Math.floor(now / 1000));
  assert.equal(s.prepare("SELECT count(*) AS n FROM events").get().n, 3);
  const id = rand();
  s.prepare(
    "INSERT INTO devices(id,name,public_key,fingerprint,status,created_at,expires_at) VALUES(?,?,?,?,'pending',?,?)",
  ).run(id, "untrusted", "fixture", "fixture", now, now + 3600000);
  let rows = await hub.admin(
    "GET",
    ["devices"],
    null,
    new URL("https://test.example/"),
  );
  assert.equal(rows.items[0].status, "pending");
  now += 2 * 86400000;
  await hub.prune();
  assert.equal(s.prepare("SELECT count(*) AS n FROM devices").get().n, 0);
  assert.equal(s.prepare("SELECT count(*) AS n FROM events").get().n, 0);
});
