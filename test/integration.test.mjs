import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { emulator, migrate, loginOwner, browser } from "./fixture.mjs";
const rand = () => randomBytes(32).toString("base64url"),
  ORIGIN = "https://fixture.example";
async function harness() {
  const owner = rand();
  const mf = emulator(owner);
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const ownerSession = await loginOwner(
      mf.dispatchFetch.bind(mf),
      ORIGIN,
      owner,
    );
    const ownerBrowser = browser(
      mf.dispatchFetch.bind(mf),
      ORIGIN,
      ownerSession,
    );
    const post = async (p, b, token, more = {}) => {
      const r = await mf.dispatchFetch(ORIGIN + p, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...more,
        },
        body: JSON.stringify(b),
      });
      return [r.status, r.status === 204 ? null : await r.json()];
    };
    const admin = async (p, b) => {
      const r = await ownerBrowser("/admin/" + p, b);
      return [r.status, await r.json()];
    };
    const newKey = () => {
      const kp = generateKeyPairSync("ed25519");
      const raw = Buffer.from(
        kp.publicKey.export({ format: "jwk" }).x,
        "base64url",
      );
      const wire = Buffer.concat([
        Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
        raw,
      ]).toString("base64");
      return { wire, priv: kp.privateKey };
    };
    const a = newKey(),
      b = newKey();
    assert.equal(
      (await admin("agent", { id: "alpha", pub: "ssh-ed25519 " + a.wire }))[0],
      201,
    );
    assert.equal(
      (await admin("agent", { id: "beta", pub: "ssh-ed25519 " + b.wire }))[0],
      201,
    );
    const dev = async (name) => {
      const [s, { token }] = await admin("device", { id: name });
      assert.equal(s, 201);
      const data = { device: name, token, credential: rand() };
      assert.equal((await post("/api/enroll", data))[0], 200);
      assert.equal((await post("/api/enroll", data))[0], 200);
      assert.equal(
        (await post("/api/enroll", { ...data, credential: rand() }))[0],
        403,
      );
      return data;
    };
    const first = await dev("box-one"),
      second = await dev("box-two");
    const challenge = async (agent, device, action) => {
      const [s, c] = await post("/api/challenge", { agent, device, action });
      assert.equal(s, 200);
      assert.equal(
        c.message,
        JSON.stringify(["aag/1", ORIGIN, c.id, agent, device, action, c.exp]),
      );
      return c;
    };
    const proof = (c, key) => ({
      id: c.id,
      signature: sign(null, Buffer.from(c.message), key).toString("base64"),
    });
    const req = async (
      action = "login",
      device = first.device,
      agent = "alpha",
      key = a.priv,
    ) => {
      let c = await challenge(agent, device, action);
      return post("/api/request", proof(c, key));
    };
    const lookup = (dev, key = a.wire, cred = dev.credential) =>
      post("/api/lookup", { device: dev.device, key }, cred);
    return {
      owner,
      ownerSession,
      ownerBrowser,
      mf,
      db,
      post,
      admin,
      a,
      b,
      first,
      second,
      challenge,
      proof,
      req,
      lookup,
    };
  } catch (e) {
    await mf.dispose();
    throw e;
  }
}
test("authenticated request → owner decision → direct device lookup; one-shot privilege; disable, replay and expiry", async () => {
  const t = await harness();
  const {
    mf,
    db,
    post,
    admin,
    a,
    b,
    first,
    second,
    challenge,
    proof,
    req,
    lookup,
  } = t;
  try {
    const limit = await mf.dispatchFetch(ORIGIN + "/console/admin/state");
    assert.equal(limit.status, 401);
    assert.equal(
      (
        await t.ownerBrowser(
          "/admin/enable",
          { kind: "agent", id: "alpha", enabled: false },
          { Origin: "https://other.example" },
        )
      ).status,
      403,
    );
    assert.equal((await lookup(first))[1].allowed, false);
    assert.equal((await lookup(first, a.wire, second.credential))[0], 403);
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM grants").first()).n,
      0,
    );
    assert.equal((await req("root-status"))[0], 409);
    const c = await challenge("alpha", first.device, "login");
    assert.equal((await post("/api/request", proof(c, b.priv)))[0], 403);
    const message = proof(c, a.priv);
    const [s, g] = await post("/api/request", message);
    assert.equal(s, 201);
    assert.equal((await post("/api/request", message))[0], 200);
    assert.equal((await lookup(first))[1].allowed, false);
    assert.equal(
      (await admin("decision", { id: g.id, decision: "allow" }))[0],
      200,
    );
    assert.equal((await lookup(first))[1].allowed, true);
    assert.equal((await lookup(first, b.wire))[1].allowed, false);
    assert.equal((await lookup(second))[1].allowed, false);
    assert.equal(
      (
        await post(
          "/api/consume",
          { device: first.device, action: "root-status" },
          first.credential,
        )
      )[0],
      204,
    );
    const [rs, op] = await req("root-status");
    assert.equal(rs, 201);
    assert.equal(
      (await admin("decision", { id: op.id, decision: "allow" }))[0],
      200,
    );
    const consume = () =>
      post(
        "/api/consume",
        { device: first.device, action: "root-status" },
        first.credential,
      );
    assert.deepEqual(
      (await Promise.all([consume(), consume()])).map((r) => r[0]).sort(),
      [200, 204],
    );
    assert.equal(
      (
        await post(
          "/api/result",
          { device: first.device, id: op.id, success: true },
          first.credential,
        )
      )[0],
      200,
    );
    assert.equal(
      (
        await post(
          "/api/result",
          { device: first.device, id: op.id, success: true },
          first.credential,
        )
      )[0],
      409,
    );
    assert.equal(
      (await admin("decision", { id: g.id, decision: "revoke" }))[0],
      200,
    );
    assert.equal((await lookup(first))[1].allowed, false);
    assert.equal((await post("/api/request", message))[1].state, "revoked");
    const [ds, dg] = await req("login", second.device);
    assert.equal(ds, 201);
    assert.equal(
      (await admin("decision", { id: dg.id, decision: "deny" }))[0],
      200,
    );
    assert.equal((await lookup(second))[1].allowed, false);
    assert.equal(
      (await admin("decision", { id: dg.id, decision: "allow" }))[0],
      409,
    );
    const [s2, g2] = await req("login", first.device, "beta", b.priv);
    assert.equal(s2, 201);
    await admin("decision", { id: g2.id, decision: "allow" });
    assert.equal((await lookup(first, b.wire))[1].allowed, true);
    await db
      .prepare("UPDATE grants SET until=unixepoch()-1 WHERE id=?")
      .bind(g2.id)
      .run();
    assert.equal((await lookup(first, b.wire))[1].allowed, false);
    const [s3, g3] = await req("login", second.device, "beta", b.priv);
    assert.equal(s3, 201);
    await admin("decision", { id: g3.id, decision: "allow" });
    await admin("enable", { id: "beta", kind: "agent", enabled: false });
    assert.equal((await lookup(second, b.wire))[1].allowed, false);
    await admin("enable", { id: "beta", kind: "agent", enabled: true });
    assert.equal((await lookup(second, b.wire))[1].allowed, false);
    const state = await (await t.ownerBrowser("/admin/state")).json();
    assert(state.audit.some((x) => x.detail === "consumed/ok"));
    assert(!JSON.stringify(state).includes(first.credential));
    const home = await mf.dispatchFetch(ORIGIN + "/console");
    assert.equal(home.status, 200);
    const policy = home.headers.get("Content-Security-Policy");
    assert.match(policy, /(?:^|; )script-src 'self'(?:;|$)/);
    assert(
      !policy.includes("unsafe-eval") && !policy.includes("unsafe-inline"),
    );
    assert.match(policy, /(?:^|; )connect-src 'self'(?:;|$)/);
    const nonce = /style-src 'self' 'nonce-([A-Za-z0-9+/]+)'/.exec(policy)?.[1];
    assert(nonce);
    assert(
      (await home.text()).includes(
        '<meta name="aag-style-nonce" content="' + nonce + '">',
      ),
    );
    const home2 = await mf.dispatchFetch(ORIGIN + "/console");
    assert.notEqual(home2.headers.get("Content-Security-Policy"), policy);

    const browserScript = await mf.dispatchFetch(ORIGIN + "/console/ui.js");
    assert.equal(browserScript.status, 200);
    new vm.Script(await browserScript.text());
    assert(
      home.headers
        .get("Content-Security-Policy")
        .includes("frame-ancestors 'none'"),
    );
  } finally {
    await mf.dispose();
  }
});
