// Interface-driver smoke only. The peer below signs test protocol messages to
// exercise actual browser controls and Hub records; it is NOT SSH/crun/Host.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { privateJson, privateBytes, tlsRequest } from "./common.mjs";

const run = promisify(execFile);
const current = fileURLToPath(new URL(".", import.meta.url));
const hub = process.env.AAG2_HUB_CHECKOUT;
const key = () => {
  const { privateKey: k, publicKey: p } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(p.export({ format: "jwk" }).x, "base64url");
  const wire = Buffer.concat([
    Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
    raw,
  ]);
  return {
    k,
    raw: raw.toString("base64"),
    ssh: "ssh-ed25519 " + wire.toString("base64"),
    fp:
      "SHA256:" +
      createHash("sha256").update(wire).digest("base64").replace(/=+$/, ""),
  };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test(
  "real Chromium driver + pinned local Hub, synthetic signed protocol peer (not real Host runtime)",
  { timeout: 240_000 },
  async () => {
    if (!path.isAbsolute(hub || ""))
      throw Error("set AAG2_HUB_CHECKOUT to local pinned candidate");
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aag2-browser-smoke-"));
    const state = path.join(temp, "hub-state");
    const server = spawn(
      process.execPath,
      [path.join(current, "serve.mjs"), "--state", state, "--hub", hub],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let serverError = "";
    server.stderr.on("data", (x) => {
      serverError += x.toString().slice(0, 2000);
    });
    try {
      for (
        let n = 0;
        n < 100 && !fs.existsSync(path.join(state, "ready.json"));
        n++
      ) {
        if (server.exitCode !== null)
          throw Error("fixture server exited: " + serverError);
        await sleep(200);
      }
      const ready = privateJson(state, "ready.json"),
        ca = privateBytes(path.join(state, "ca.pem")),
        origin = ready.origin;
      // An untrusted browser context cannot load this endpoint. The real helper
      // must later succeed via the isolated NSS CA, not via ignoreTLS.
      const bareHome = path.join(temp, "untrusted-browser");
      fs.mkdirSync(bareHome, { mode: 0o700 });
      const browser = await chromium.launch({
        headless: true,
        ...(process.env.AAG_BROWSER
          ? { executablePath: process.env.AAG_BROWSER }
          : {}),
        env: {
          ...process.env,
          HOME: bareHome,
          XDG_CONFIG_HOME: bareHome,
          XDG_CACHE_HOME: bareHome,
        },
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
          "--no-proxy-server",
        ],
      });
      try {
        const ctx = await browser.newContext({ ignoreHTTPSErrors: false });
        const p = await ctx.newPage();
        await assert.rejects(
          p.goto(origin + "/console"),
          /CERT_AUTHORITY_INVALID|CERT_INVALID|ERR_CERT/,
        );
        await ctx.close();
      } finally {
        await browser.close();
      }
      console.log(
        "PASS untrusted Chromium rejected the disposable TLS CA before explicit private trust.",
      );
      async function owner(method, target, body) {
        const args = [
          path.join(hub, "hub/v2/interop/owner.mjs"),
          "--state",
          state,
          method,
          target,
          ...(body === undefined ? [] : [JSON.stringify(body)]),
        ];
        return JSON.parse(
          (
            await run(process.execPath, args, {
              timeout: 15000,
              maxBuffer: 256 * 1024,
            })
          ).stdout,
        );
      }
      async function browserOp(action, id) {
        const r = await run(
          process.execPath,
          [
            path.join(current, "browser-owner.mjs"),
            "--state",
            state,
            action,
            id,
          ],
          { timeout: 70_000, maxBuffer: 256 * 1024 },
        );
        assert.match(r.stdout, /PASS Chromium owner UI/);
        console.log(r.stdout.trim());
      }
      const hostKey = key(),
        agentKey = key(),
        hubPub = createPublicKey({
          key: {
            kty: "OKP",
            crv: "Ed25519",
            x: Buffer.from(ready.hub_public_key, "base64").toString(
              "base64url",
            ),
          },
          format: "jwk",
        });
      const pair = await tlsRequest(origin, ca, "POST", "/api/v2/pair", {
        name: "synthetic-peer-smoke",
        public_key: hostKey.raw,
        matching_code: ready.pairing_code,
      });
      assert.equal(pair.status, 202);
      const dev = pair.body.device_id;
      async function signed(op, fields = {}, expected = 200) {
        const route = "/api/v2/host/" + op,
          nonce = randomBytes(16).toString("hex");
        const payload = Buffer.from(
          JSON.stringify({
            device_id: dev,
            nonce,
            issued_at: Date.now(),
            ...fields,
          }),
        ).toString("base64url");
        const body = {
          payload,
          signature: sign(
            null,
            Buffer.from("AAG2-HOST\n" + route + "\n" + payload),
            hostKey.k,
          ).toString("base64url"),
        };
        const r = await tlsRequest(origin, ca, "POST", route, body);
        assert.equal(r.status, expected, op);
        if (expected >= 300) return r.body;
        assert(
          verify(
            null,
            Buffer.from("AAG2-HUB\n" + route + "\n" + r.body.payload),
            hubPub,
            Buffer.from(r.body.signature, "base64url"),
          ),
        );
        const out = JSON.parse(Buffer.from(r.body.payload, "base64url"));
        assert.equal(out.nonce, nonce);
        return out;
      }
      await browserOp("device-approve", dev);
      const agent = (
        await owner("POST", "agents", {
          name: "synthetic-smoke-agent",
          public_key: agentKey.ssh,
        })
      ).id;
      await owner("POST", "policies", {
        device_id: dev,
        agent_id: agent,
        kind: "session",
        resource_id: null,
        mode: "shell",
        effect: "ask",
        max_ttl_seconds: 600,
      });
      const resource = (
        await owner("POST", "resources", {
          device_id: dev,
          name: "synthetic-export",
          kind: "directory",
          path: "/srv/aag-fixture/smoke",
          max_mode: "rw",
          max_ttl_seconds: 240,
        })
      ).id;
      const command = (
        await owner("POST", "resources", {
          device_id: dev,
          name: "fixed-stat",
          kind: "command",
          action: "fixture-stat",
          max_mode: "once",
          max_ttl_seconds: 300,
        })
      ).id;
      await owner("POST", "policies", {
        device_id: dev,
        agent_id: agent,
        kind: "directory",
        resource_id: resource,
        mode: "rw",
        effect: "ask",
        max_ttl_seconds: 240,
      });
      await owner("POST", "policies", {
        device_id: dev,
        agent_id: agent,
        kind: "command",
        resource_id: command,
        mode: "once",
        effect: "ask",
        max_ttl_seconds: 300,
      });
      await signed("key-check", { fingerprint: agentKey.fp });
      const sid = (
        await signed("session-open", { fingerprint: agentKey.fp }, 202)
      ).session_id;
      await browserOp("session-approve", sid);
      assert.equal(
        (await signed("lease", { session_id: sid })).status,
        "active",
      );
      const req = (
        await signed(
          "request",
          {
            session_id: sid,
            kind: "directory",
            resource_id: resource,
            mode: "rw",
            ttl_seconds: 240,
          },
          202,
        )
      ).request_id;
      await browserOp("directory-approve", req);
      assert(
        (await signed("lease", { session_id: sid })).grants.some(
          (g) => g.request_id === req && g.mode === "rw",
        ),
      );
      await signed("outcome", {
        session_id: sid,
        kind: "directory",
        subject_id: req,
        resource_id: resource,
        mode: "rw",
        result: "mounted",
      });
      await browserOp("assert-directory-mounted", req);
      const op = (
        await signed(
          "request",
          {
            session_id: sid,
            kind: "command",
            resource_id: command,
            mode: "once",
            ttl_seconds: 180,
          },
          202,
        )
      ).request_id;
      await browserOp("privilege-approve", op);
      assert.equal(
        (await signed("consume", { session_id: sid, request_id: op })).status,
        "consumed",
      );
      await signed("consume", { session_id: sid, request_id: op }, 403);
      await signed("outcome", {
        session_id: sid,
        kind: "command",
        subject_id: op,
        resource_id: command,
        action: "fixture-stat",
        result: "completed",
      });
      await browserOp("assert-privilege-completed", op);
      await browserOp("directory-revoke", req);
      assert.deepEqual((await signed("lease", { session_id: sid })).grants, []);
      await signed("outcome", {
        session_id: sid,
        kind: "directory",
        subject_id: req,
        resource_id: resource,
        mode: "rw",
        result: "removed",
      });
      await browserOp("assert-directory-removed", req);
      await browserOp("session-revoke", sid);
      await signed("lease", { session_id: sid }, 403);
      await signed("outcome", {
        session_id: sid,
        kind: "session",
        subject_id: sid,
        result: "stopped",
      });
      await browserOp("assert-session-stopped", sid);
      console.log(
        "PASS actual HTTPS/D1 browser-driver smoke, approvals and signed synthetic peer receipts. Real Host SSH/crun acceptance remains a separate combined runner.",
      );
    } catch (e) {
      if (e.stderr) console.error(String(e.stderr).slice(0, 1500));
      throw e;
    } finally {
      server.kill("SIGTERM");
      await new Promise((r) => {
        if (server.exitCode !== null || server.signalCode !== null) r();
        else server.once("close", r);
      });
      fs.rmSync(temp, { recursive: true, force: true });
    }
  },
);
