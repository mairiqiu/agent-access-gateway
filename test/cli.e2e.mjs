import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { emulator, migrate, loginOwner, browser } from "./fixture.mjs";
const cli = process.env.AAG_E2E_BIN;
function run(prog, args, env = {}, input = "") {
  return new Promise((res, rej) => {
    const p = spawn(prog, args, {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    p.stdin.on("error", () => {});
    p.stdin.end(input);
    p.stdout.on("data", (s) => (out += s));
    p.stderr.on("data", (s) => (err += s));
    p.on("error", rej);
    p.on("close", (code) => res({ code, out, err }));
  });
}
test("real Go CLI ↔ Worker ↔ D1 round trip: device-initiated register, sign, reject, allow, revoke", async () => {
  assert(cli, "set AAG_E2E_BIN to a locally built fixture executable");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aag-cli-test-"));
  const env = { AAG_FIXTURE_CONFIG: path.join(dir, "device.json") },
    owner = randomBytes(32).toString("base64url");
  const mf = emulator(owner);
  try {
    const origin = (await mf.ready).origin,
      db = await mf.getD1Database("DB");
    await migrate(db);
    const ownerSession = await loginOwner(fetch, origin, owner);
    const ownerBrowser = browser(fetch, origin, ownerSession);
    const admin = async (p, b) => {
      const r = await ownerBrowser("/admin/" + p, b);
      assert(r.ok, "owner request " + r.status);
      return r.json();
    };
    const id = path.join(dir, "disposable");
    assert.equal(
      (
        await run("ssh-keygen", [
          "-q",
          "-t",
          "ed25519",
          "-C",
          "test-only",
          "-f",
          id,
          "-N",
          "",
        ])
      ).code,
      0,
    );
    const pub = await fs.readFile(id + ".pub", "utf8"),
      key = pub.split(" ")[1];
    await admin("agent", { id: "alice", pub });
    const code = randomBytes(24).toString("hex");
    await admin("pair-settings", { enabled: true, code });
    const args = [
      "register",
      "--origin",
      origin,
      "--device",
      "demo",
      "--wait=0",
      "--code-stdin",
    ];
    const pending = await run(cli, args, env, code + "\n");
    assert.equal(pending.code, 0, pending.err);
    const pair = /fingerprint: SHA256:([a-f0-9]{64})/.exec(pending.out)?.[1];
    assert(pair);
    await assert.rejects(fs.readFile(env.AAG_FIXTURE_CONFIG), {
      code: "ENOENT",
    });
    await admin("pair-decision", { id: pair, decision: "allow" });
    const registered = await run(cli, args, env);
    assert.equal(registered.code, 0, registered.err);
    assert(registered.out.includes("device registered: demo"));
    const lookup = () => run(cli, ["lookup", "agent", "ssh-ed25519", key], env);
    assert.notEqual((await lookup()).code, 0);
    const ans = await run(
      cli,
      [
        "request",
        "--agent",
        "alice",
        "--device",
        "demo",
        "--action",
        "login",
        "--origin",
        origin,
        "--identity",
        id,
      ],
      env,
    );
    assert.equal(ans.code, 0, ans.err);
    const grant = ans.out.match(/^request ([a-f0-9]{64}): pending\n$/)?.[1];
    assert(grant);
    assert.notEqual((await lookup()).code, 0);
    await admin("decision", { id: grant, decision: "allow" });
    const yes = await lookup();
    assert.equal(yes.code, 0, yes.err);
    assert.equal(
      yes.out,
      'restrict,command="/usr/local/libexec/aag read-status" ssh-ed25519 ' +
        key +
        "\n",
    );
    await admin("decision", { id: grant, decision: "revoke" });
    assert.notEqual((await lookup()).code, 0);
  } finally {
    await mf.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
