import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { emulator } from "./fixture.mjs";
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
test("real Go CLI ↔ Worker ↔ D1 round trip: enroll, sign, reject, allow, revoke", async () => {
  assert(cli, "set AAG_E2E_BIN to a locally built fixture executable");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aag-cli-test-"));
  const env = { AAG_FIXTURE_CONFIG: path.join(dir, "device.json") },
    owner = randomBytes(32).toString("base64url");
  const mf = emulator(owner, randomBytes(32).toString("base64url"));
  try {
    const origin = (await mf.ready).origin,
      db = await mf.getD1Database("DB");
    for (const s of (await fs.readFile("migrations/0001_create.sql", "utf8"))
      .trim()
      .split(/;\s*\n(?=(?:CREATE|PRAGMA) )/))
      await db.prepare(s).run();
    const admin = async (p, b) => {
      const r = await fetch(origin + "/admin/" + p, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + owner,
        },
        body: JSON.stringify(b),
      });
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
    const { token } = await admin("device", { id: "demo" });
    const enroll = () =>
      run(
        cli,
        ["enroll", "--origin", origin, "--device", "demo"],
        env,
        token + "\n",
      );
    assert.equal((await enroll()).code, 0);
    assert.equal((await enroll()).code, 0);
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
