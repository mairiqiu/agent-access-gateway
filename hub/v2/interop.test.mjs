import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import {
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
  createHash,
} from "node:crypto";
import { tlsReq } from "./interop/common.mjs";
const exec = promisify(execFile);
test(
  "real HTTPS loopback bridge: device proof, owner-only key+policy, scoped RW grant, revoke live lease, no unapproved credentials",
  { timeout: 30000 },
  async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "aag-v2-ci-")),
      dir = path.join(tmp, "fixture");
    const child = spawn(
      process.execPath,
      ["hub/v2/interop/serve.mjs", "--state", dir],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let err = "";
    child.stderr.on("data", (c) => (err += c));
    try {
      let ready;
      for (let i = 0; i < 180; i++) {
        if (child.exitCode !== null)
          throw Error("fixture startup failed: " + err.slice(0, 1000));
        try {
          ready = JSON.parse(await fs.readFile(path.join(dir, "ready.json")));
          break;
        } catch {}
        await new Promise((r) => setTimeout(r, 50));
      }
      assert(ready);
      assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
      assert.equal(
        (await fs.stat(path.join(dir, "owner.json"))).mode & 0o777,
        0o600,
      );
      const ca = await fs.readFile(ready.ca_file);
      const post = (route, b) => tlsReq(ready.origin, ca, "POST", route, b);
      const owner = async (method, suffix, data) =>
        JSON.parse(
          (
            await exec(process.execPath, [
              "hub/v2/interop/owner.mjs",
              "--state",
              dir,
              method,
              suffix,
              ...(data === undefined ? [] : [JSON.stringify(data)]),
            ])
          ).stdout,
        );
      const devKey = generateKeyPairSync("ed25519"),
        agentKey = generateKeyPairSync("ed25519"),
        pk = (k) =>
          Buffer.from(k.publicKey.export({ format: "jwk" }).x, "base64url");
      const pair = await post("/api/v2/pair", {
        name: "actual TLS client",
        public_key: pk(devKey).toString("base64"),
        matching_code: ready.pairing_code,
      });
      assert.equal(pair.status, 202);
      assert.equal(pair.body.hub_public_key, ready.hub_public_key);
      const dev = pair.body.device_id;
      const signingPublic = Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(ready.hub_public_key, "base64"),
      ]);
      const call = async (op, extra) => {
        const nonce = randomBytes(16).toString("hex"),
          route = "/api/v2/host/" + op,
          payload = Buffer.from(
            JSON.stringify({
              device_id: dev,
              issued_at: Date.now(),
              nonce,
              ...extra,
            }),
          ).toString("base64url"),
          signature = sign(
            null,
            Buffer.from("AAG2-HOST\n" + route + "\n" + payload),
            devKey.privateKey,
          ).toString("base64url");
        const r = await post(route, { payload, signature });
        assert.equal(r.status, 200);
        assert(
          verify(
            null,
            Buffer.from("AAG2-HUB\n" + route + "\n" + r.body.payload),
            { key: signingPublic, type: "spki", format: "der" },
            Buffer.from(r.body.signature, "base64url"),
          ),
        );
        const v = JSON.parse(Buffer.from(r.body.payload, "base64url"));
        assert.equal(v.nonce, nonce);
        assert.equal(v.device_id, dev);
        return v;
      };
      await owner("POST", "devices/" + dev + "/approve", {});
      const blob = Buffer.concat([
          Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
          pk(agentKey),
        ]),
        fingerprint =
          "SHA256:" +
          createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
      const ag = (
        await owner("POST", "agents", {
          name: "test authority",
          public_key: "ssh-ed25519 " + blob.toString("base64"),
        })
      ).id;
      await owner("POST", "policies", {
        device_id: dev,
        agent_id: ag,
        kind: "session",
        resource_id: null,
        mode: "shell",
        effect: "allow",
        max_ttl_seconds: 200,
      });
      const s = await call("session-open", { fingerprint });
      let r = await owner("POST", "resources", {
        device_id: dev,
        kind: "directory",
        path: "/example/export",
        name: "fixture-only",
        max_mode: "rw",
        max_ttl_seconds: 90,
      });
      await owner("POST", "policies", {
        device_id: dev,
        agent_id: ag,
        resource_id: r.id,
        kind: "directory",
        mode: "rw",
        effect: "allow",
        max_ttl_seconds: 60,
      });
      await call("request", {
        session_id: s.session_id,
        resource_id: r.id,
        kind: "directory",
        mode: "rw",
        ttl_seconds: 50,
      });
      const lease = await call("lease", { session_id: s.session_id });
      assert.equal(lease.grants[0].mode, "rw");
      await owner("DELETE", "resources/" + r.id);
      assert.deepEqual(
        (await call("lease", { session_id: s.session_id })).grants,
        [],
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }
      await fs.rm(tmp, { recursive: true });
    }
  },
);
