// Real browser -> local TLS -> pinned candidate Hub workerd -> disposable D1.
// No production address, real account, external push, shell or device is used.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { readFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import https from "node:https";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { chromium } from "playwright-core";
import { loginOwner, browser } from "./fixture.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const hubCheckout = process.env.AAG2_HUB_CHECKOUT;
const captureDir = process.env.AAG2_UI_CAPTURES;
const pinned = "aag-hub/2.0-candidate.2";
const admin = "/api/v2/admin/";
const base = "/fixture-private-console";
const secret = () => randomBytes(32).toString("base64url");
const nonce = () => randomBytes(16).toString("hex");
const key = () => {
  const { privateKey: k, publicKey: p } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(p.export({ format: "jwk" }).x, "base64url");
  const wire = Buffer.concat([
    Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
    raw,
  ]);
  return {
    k,
    p,
    raw: raw.toString("base64"),
    ssh: "ssh-ed25519 " + wire.toString("base64"),
    fp:
      "SHA256:" +
      createHash("sha256").update(wire).digest("base64").replace(/=+$/, ""),
  };
};
const files = [
  "hub/v2/worker.mjs",
  "hub/v2/protocol.mjs",
  "hub/v2/store.mjs",
  "hub/v2/core.mjs",
  "hub/v2/outcome.mjs",
  "worker/auth.mjs",
  "worker/limits.mjs",
  "worker/notifications.mjs",
  "shared/approval-links.mjs",
];
const mime = {
  "index.html": "text/html; charset=utf-8",
  "ui.js": "application/javascript; charset=utf-8",
  "ui.css": "text/css; charset=utf-8",
  "logo.svg": "image/svg+xml",
  "favicon.svg": "image/svg+xml",
};
test(
  "real signed Hub with actual candidate owner UI; no demo source or production route",
  { timeout: 180000 },
  async () => {
    if (
      typeof hubCheckout !== "string" ||
      !path.isAbsolute(hubCheckout) ||
      hubCheckout.includes("://")
    )
      throw Error("AAG2_HUB_CHECKOUT must be an explicit local checkout path");
    assert.equal(
      JSON.parse(
        await readFile(path.join(hubCheckout, "hub/v2/contract.json"), "utf8"),
      ).contract,
      pinned,
    );
    const built = path.join(project, ".aag2-ui-build");
    const assets = Object.fromEntries(
      await Promise.all(
        ["index.html", "ui.js", "ui.css"].map(async (f) => [
          f,
          await readFile(path.join(built, f)),
        ]),
      ),
    );
    assets["logo.svg"] = await readFile(
      path.join(project, "web/assets/aag-logo.svg"),
    );
    assets["favicon.svg"] = await readFile(
      path.join(project, "web/assets/aag-favicon.svg"),
    );
    assert(!assets["ui.js"].includes("aag2-fixture-demo-only"));
    assert(!assets["ui.js"].includes("NAS 演示机"));
    const scratch = await mkdtemp(path.join(os.tmpdir(), "aag2-ui-tls-"));
    let mf, server, chrome, ctx, origin;
    const ownerPw = secret(),
      hubKey = key();
    const outbound = [];
    const pageErrors = [];
    const mutations = [];
    try {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-sha256",
          "-nodes",
          "-days",
          "1",
          "-keyout",
          path.join(scratch, "test.key"),
          "-out",
          path.join(scratch, "test.crt"),
          "-subj",
          "/CN=AAG2 isolated test only",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
        ],
        { stdio: "ignore", timeout: 30000 },
      );
      mf = new Miniflare({
        host: "127.0.0.1",
        port: 0,
        telemetry: { enabled: false },
        enableDevRegistry: false,
        workers: [
          {
            dev: {
              outboundService: {
                type: "fetcher",
                handler(req) {
                  outbound.push(new URL(req.url).origin);
                  return new Response(null, { status: 503 });
                },
              },
            },
            config: {
              name: "ui-v2-isolated",
              compatibilityDate: "2025-11-01",
              manifest: {
                mainModule: files[0],
                modulesRoot: hubCheckout,
                modules: Object.fromEntries(
                  await Promise.all(
                    files.map(async (n) => [
                      n,
                      {
                        type: "esm",
                        contents: await readFile(
                          path.join(hubCheckout, n),
                          "utf8",
                        ),
                      },
                    ]),
                  ),
                ),
              },
              env: {
                DB: { type: "d1", id: "aag2-ui-fresh-only" },
                ADMIN_PASSWORD: { type: "text", value: ownerPw },
                ADMIN_PATH: { type: "text", value: base },
                AAG_HUB_SIGNING_KEY: {
                  type: "text",
                  value: hubKey.k
                    .export({ format: "der", type: "pkcs8" })
                    .toString("base64"),
                },
              },
            },
          },
        ],
      });
      const db = await mf.getD1Database("DB");
      const ddl = (
        await readFile(path.join(hubCheckout, "hub/v2/schema.sql"), "utf8")
      )
        .replace(/^--.*$/gm, "")
        .trim()
        .split(/;\n(?=(?:CREATE|PRAGMA|INSERT) )/)
        .filter(Boolean);
      await db.batch(ddl.map((sql) => db.prepare(sql)));
      server = https.createServer(
        {
          key: await readFile(path.join(scratch, "test.key")),
          cert: await readFile(path.join(scratch, "test.crt")),
          minVersion: "TLSv1.2",
        },
        async (req, res) => {
          try {
            if (
              !req.url?.startsWith("/") ||
              req.url.startsWith("//") ||
              req.url.includes("\\") ||
              req.headers.host !== new URL(origin).host
            ) {
              res.writeHead(400).end();
              return;
            }
            const url = new URL(req.url, origin),
              p = url.pathname;
            const name =
              p === base || p === base + "/"
                ? "index.html"
                : p.startsWith(base + "/")
                  ? p.slice(base.length + 1)
                  : "";
            if (req.method === "GET" && Object.hasOwn(assets, name)) {
              let data = assets[name];
              const headers = {
                "Content-Type": mime[name],
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
              };
              if (name === "index.html") {
                const n = secret();
                headers["Content-Security-Policy"] =
                  "default-src 'none'; script-src 'self'; style-src 'self' 'nonce-" +
                  n +
                  "'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
                data = Buffer.from(
                  data
                    .toString()
                    .replaceAll("__AAG_ADMIN_PATH__", base)
                    .replace("__AAG_STYLE_NONCE__", n),
                );
              }
              res.writeHead(200, headers).end(data);
              return;
            }
            if (
              !p.startsWith(admin) &&
              !p.startsWith(base + "/auth/") &&
              p !== base + "/admin/notifications"
            ) {
              res.writeHead(404).end();
              return;
            }
            let total = 0;
            const chunks = [];
            for await (const c of req) {
              if ((total += c.length) > 24576) {
                res.writeHead(413).end();
                return;
              }
              chunks.push(c);
            }
            const headers = {};
            for (const h of ["cookie", "origin", "x-aag-csrf", "content-type"])
              if (typeof req.headers[h] === "string")
                headers[h] = req.headers[h];
            headers["cf-connecting-ip"] = "127.0.0.1";
            const r = await mf.dispatchFetch(origin + req.url, {
              method: req.method,
              headers,
              ...(total ? { body: Buffer.concat(chunks) } : {}),
            });
            const h = Object.fromEntries(r.headers);
            res.writeHead(r.status, h).end(Buffer.from(await r.arrayBuffer()));
          } catch (e) {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          }
        },
      );
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      origin = "https://127.0.0.1:" + server.address().port;
      const ownerFixture = await loginOwner(
        mf.dispatchFetch.bind(mf),
        origin,
        ownerPw,
        base,
      );
      const owner = browser(
        mf.dispatchFetch.bind(mf),
        origin,
        ownerFixture,
        base,
      );
      const get = async (collection) => {
        const r = await owner(admin + collection + "?limit=100");
        assert.equal(r.status, 200);
        return (await r.json()).items;
      };
      const post = async (collection, body) => {
        const r = await owner(admin + collection, body);
        assert.equal(
          r.status,
          200,
          collection + " fixture setup failed " + r.status,
        );
        return r.json();
      };
      const hostKey = key(),
        agentKey = key();
      let deviceId;
      const host = async (op, fields = {}, status = 200) => {
        const p = "/api/v2/host/" + op,
          payload = Buffer.from(
            JSON.stringify({
              device_id: deviceId,
              nonce: nonce(),
              issued_at: Date.now(),
              ...fields,
            }),
          ).toString("base64url");
        const envelope = {
          payload,
          signature: sign(
            null,
            Buffer.from("AAG2-HOST\n" + p + "\n" + payload),
            hostKey.k,
          ).toString("base64url"),
        };
        const r = await mf.dispatchFetch(origin + p, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(envelope),
        });
        assert.equal(r.status, status, op + " host status");
        const b = await r.json();
        if (status < 300) {
          assert(
            verify(
              null,
              Buffer.from("AAG2-HUB\n" + p + "\n" + b.payload),
              hubKey.p,
              Buffer.from(b.signature, "base64url"),
            ),
          );
          return JSON.parse(Buffer.from(b.payload, "base64url"));
        }
        return b;
      };
      chrome = await chromium.launch({
        headless: true,
        ...(process.env.AAG_BROWSER
          ? { executablePath: process.env.AAG_BROWSER }
          : {}),
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
          "--no-proxy-server",
        ],
      });
      ctx = await chrome.newContext({
        viewport: { width: 1440, height: 980 },
        ignoreHTTPSErrors: true,
        hasTouch: true,
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
      }); // loopback ephemeral CA only
      await ctx.route("**/*", (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      const p = await ctx.newPage();
      p.setDefaultTimeout(8000);
      p.on("pageerror", (e) => pageErrors.push(e.message));
      p.on("console", (m) => {
        if (
          m.type() === "error" &&
          /Content Security Policy|Uncaught|Refused to/i.test(m.text())
        )
          pageErrors.push(m.text().slice(0, 250));
      });
      p.on("request", (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith(admin) && r.method() !== "GET")
          mutations.push([r.method(), u.pathname]);
      });
      const by = (name) => p.getByTestId(name);
      const visible = async (l) => l.waitFor({ state: "visible" });
      const nav = async (name, mobile = false) => {
        if (mobile) await by("mobile-menu-toggle").click();
        await by((mobile ? "mobile-nav-" : "nav-") + name).click();
        await p.locator(".soy-page-title").waitFor({ state: "visible" });
      };
      const refresh = async () => {
        const wait = p.waitForResponse(
          (r) => new URL(r.url()).pathname === admin + "devices",
        );
        await by("aag2-refresh").click();
        await wait;
        await by("aag2-refresh").waitFor({ state: "visible" });
      };
      const confirm = async (endpoint) => {
        await visible(by("aag2-confirm"));
        assert.equal(await by("aag2-confirm").isEnabled(), false);
        await by("aag2-confirm-scope").click();
        assert.equal(await by("aag2-confirm").isEnabled(), true);
        const response = p.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === admin + endpoint &&
            r.request().method() !== "GET",
        );
        await by("aag2-confirm").click();
        assert.equal(
          (await response).status(),
          200,
          endpoint + " browser decision",
        );
        await by("aag2-confirm").waitFor({ state: "hidden" });
      };
      const select = async (field, label) => {
        await by(field).click();
        await p
          .locator(".n-base-select-option")
          .filter({ hasText: label })
          .first()
          .click();
      };
      const shots = async (name) => {
        if (captureDir) {
          assert(
            path.isAbsolute(captureDir) &&
              !captureDir.startsWith(project + path.sep),
          );
          await mkdir(captureDir, { recursive: true });
          assert.equal(await p.locator("input[type=password]").count(), 0);
          await p.mouse.move(2, 2);
          await p.waitForTimeout(300);
          await p.screenshot({
            path: path.join(captureDir, name + ".png"),
            animations: "disabled",
          });
        }
      };
      await p.goto(origin + base);
      await visible(by("login-password"));
      assert.equal(await by("aag2-fixture-note").count(), 0);
      await by("login-password").fill(ownerPw);
      await by("login-submit").click();
      await visible(by("aag2-dashboard"));
      await visible(by("nav-devices"));
      await nav("devices");
      await visible(by("pair-generate-open"));
      await by("pair-generate-open").click();
      await by("pair-confirm").click();
      await visible(by("matching-code-output"));
      const code = await by("matching-code-output")
        .locator("input")
        .inputValue();
      assert.match(code, /^[A-Za-z0-9_-]{32}$/);
      await p.getByRole("button", { name: "完成", exact: true }).click();
      const pair = await mf.dispatchFetch(origin + "/api/v2/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "NAS 隔离验收",
          public_key: hostKey.raw,
          matching_code: code,
        }),
      });
      assert.equal(pair.status, 202);
      deviceId = (await pair.json()).device_id;
      await refresh();
      await visible(by("device-" + deviceId));
      const count = mutations.length;
      await p.goto(origin + base + "#device=" + deviceId);
      await visible(by("identity-full-fingerprint"));
      assert.equal(mutations.length, count);
      assert.equal((await get("devices"))[0].status, "pending");
      // Explicit navigation only locates the record; ordinary review follows.
      await p.getByRole("button", { name: "关闭", exact: true }).last().click();
      await by("device-" + deviceId)
        .getByTestId("identity-approve")
        .click();
      await confirm("devices/" + deviceId + "/approve");
      assert.equal((await get("devices"))[0].status, "trusted");
      await by("identity-tab-trusted").click();
      await visible(by("device-" + deviceId));
      await shots("devices-desktop");
      await nav("agents");
      await by("identity-agent-add").click();
      await by("identity-agent-name").locator("input").fill("Agent 隔离验收");
      await by("identity-agent-public-key")
        .locator("textarea")
        .fill(agentKey.ssh);
      await by("identity-agent-add-submit").click();
      await confirm("agents");
      const agentId = (await get("agents"))[0].id;
      assert.equal((await get("agents"))[0].fingerprint, agentKey.fp);
      await visible(by("agent-" + agentId));
      await shots("agents-desktop");

      // Create the exact session policy through the actual owner interface.
      await nav("policies");
      await by("resource-tab-session").click();
      await by("resource-policy-create").click();
      await select("resource-form-device", "NAS 隔离验收");
      await select("resource-form-agent", "Agent 隔离验收");
      await by("resource-policy-review").click();
      await confirm("policies");
      const sessionPolicy = (await get("policies")).find(
        (r) => r.kind === "session",
      );
      assert.equal(sessionPolicy.effect, "ask");
      assert.equal(sessionPolicy.device_id, deviceId);
      assert.equal(sessionPolicy.agent_id, agentId);
      await visible(by("resource-policy-row-" + sessionPolicy.id));
      await shots("session-policy-desktop");
      // Other resource declarations use the same real Hub API; test browser
      // additionally exercises exact directory declaration and policy creation.
      await by("resource-tab-resources").click();
      await by("resource-policy-create").click();
      await select("resource-form-device", "NAS 隔离验收");
      await by("resource-form-name").locator("input").fill("documents-test");
      await by("resource-form-source")
        .locator("input")
        .fill("/srv/aag-fixture/documents");
      await by("resource-policy-review").click();
      await confirm("resources");
      const dir = (await get("resources")).find((r) => r.kind === "directory");
      assert.equal(dir.path, "/srv/aag-fixture/documents");
      assert.equal(dir.mount_path, "/aag/grants/" + dir.id);
      assert.equal(dir.max_mode, "ro");
      await by("resource-tab-directory").click();
      await by("resource-policy-create").click();
      await select("resource-form-device", "NAS 隔离验收");
      await select("resource-form-agent", "Agent 隔离验收");
      await select("resource-form-resource", "documents-test");
      await by("resource-policy-review").click();
      await confirm("policies");
      const dp = (await get("policies")).find((r) => r.kind === "directory");
      assert.equal(dp.effect, "ask");
      assert.equal(dp.resource_id, dir.id);
      const cmd = await post("resources", {
        device_id: deviceId,
        name: "fixed-stat",
        kind: "command",
        action: "fixture-stat",
        max_mode: "once",
        max_ttl_seconds: 180,
      });
      await post("policies", {
        device_id: deviceId,
        agent_id: agentId,
        kind: "command",
        resource_id: cmd.id,
        mode: "once",
        effect: "ask",
        max_ttl_seconds: 180,
      });
      const checked = await host("key-check", { fingerprint: agentKey.fp });
      assert.equal(checked.status, "trusted");
      const opened = await host(
        "session-open",
        { fingerprint: agentKey.fp },
        202,
      );
      const sid = opened.session_id;
      assert.equal(opened.status, "pending");
      await nav("approvals");
      await refresh();
      await visible(by("sessions-row-" + sid));
      await shots("session-pending-desktop");
      await by("session-approve-" + sid).click();
      await confirm("sessions/" + sid + "/approve");
      const lease = await host("lease", { session_id: sid });
      assert.equal(lease.status, "active");
      assert.deepEqual(lease.grants, []);
      await by("access-tab-current").click();
      await visible(by("sessions-row-" + sid));
      await shots("session-active-desktop");

      const request = await host(
        "request",
        {
          session_id: sid,
          kind: "directory",
          resource_id: dir.id,
          mode: "ro",
          ttl_seconds: 120,
        },
        202,
      );
      await nav("directories");
      await refresh();
      await visible(by("directories-row-" + request.request_id));
      await by("directory-detail-" + request.request_id).click();
      await visible(
        p
          .locator(".aag2-detail")
          .getByText("/srv/aag-fixture/documents", { exact: true }),
      );
      await visible(
        p
          .locator(".aag2-detail")
          .getByText("/aag/grants/" + dir.id, { exact: true }),
      );
      // The details dialog action leads to a fresh explicit review/checkbox.
      await p
        .locator(".aag2-detail")
        .getByRole("button", { name: "批准", exact: true })
        .click();
      await confirm("requests/" + request.request_id + "/approve");
      const mounted = await host("lease", { session_id: sid });
      assert(
        mounted.grants.some(
          (r) =>
            r.request_id === request.request_id &&
            r.mode === "ro" &&
            r.path === dir.path &&
            r.mount_path === dir.mount_path,
        ),
      );
      await by("access-tab-current").click();
      await visible(by("directories-row-" + request.request_id));
      assert.match(
        await by("directories-row-" + request.request_id).innerText(),
        /许可有效·待确认/,
      );
      const mountedAck = await host("outcome", {
        session_id: sid,
        kind: "directory",
        subject_id: request.request_id,
        result: "mounted",
        resource_id: dir.id,
        mode: "ro",
      });
      assert.equal(mountedAck.status, "recorded");
      await refresh();
      await by("directories-row-" + request.request_id)
        .getByText("主机报告挂载", { exact: true })
        .waitFor();
      await shots("directory-mounted-desktop");
      await by("directory-revoke-" + request.request_id).click();
      await confirm("requests/" + request.request_id + "/revoke");
      assert.deepEqual((await host("lease", { session_id: sid })).grants, []);
      await by("access-tab-history").click();
      await by("directories-row-" + request.request_id)
        .getByText("已撤销·待确认", { exact: true })
        .waitFor();
      await host("outcome", {
        session_id: sid,
        kind: "directory",
        subject_id: request.request_id,
        result: "removed",
        resource_id: dir.id,
        mode: "ro",
      });
      await refresh();
      await by("directories-row-" + request.request_id)
        .getByText("主机报告卸载", { exact: true })
        .waitFor();
      await shots("directory-removed-desktop");

      const q = await host(
        "request",
        {
          session_id: sid,
          kind: "command",
          resource_id: cmd.id,
          mode: "once",
          ttl_seconds: 90,
        },
        202,
      );
      await nav("privileges");
      await refresh();
      await visible(by("priv-request-" + q.request_id));
      await by("priv-request-details-" + q.request_id).click();
      await visible(by("privilege-parameters"));
      assert.match(
        await by("privilege-parameters").innerText(),
        /host-private-marker/,
      );
      await by("privilege-approve").click();
      await confirm("requests/" + q.request_id + "/approve");
      assert.equal(
        (await host("consume", { session_id: sid, request_id: q.request_id }))
          .status,
        "consumed",
      );
      await host("consume", { session_id: sid, request_id: q.request_id }, 403);
      await refresh();
      await by("privilege-history").click();
      await visible(by("priv-request-" + q.request_id));
      assert.match(
        await by("priv-request-" + q.request_id).innerText(),
        /已领取.*结果未确认/,
      );
      await host("outcome", {
        session_id: sid,
        kind: "command",
        subject_id: q.request_id,
        result: "completed",
        resource_id: cmd.id,
        action: "fixture-stat",
      });
      await refresh();
      await by("priv-request-" + q.request_id)
        .getByText("主机报告完成", { exact: true })
        .waitFor();
      await shots("privilege-history-desktop");

      // Narrow-screen workflow and actual control-plane revoke; no false claim
      // that the host runtime already acknowledged termination.
      for (const width of [390, 320]) {
        await p.setViewportSize({ width, height: 844 });
        for (const section of [
          "devices",
          "agents",
          "directories",
          "policies",
          "privileges",
          "notifications",
          "audit",
          "approvals",
        ]) {
          await nav(section, true);
          assert(
            await p.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
            "overflow " + section + " at " + width,
          );
        }
        await by("access-tab-current").click();
        await visible(by("sessions-row-" + sid));
        await shots("session-active-" + width);
      }
      await by("session-detail-" + sid).click();
      await p.getByRole("button", { name: "强制结束", exact: true }).click();
      await confirm("sessions/" + sid + "/revoke");
      await host("lease", { session_id: sid }, 403);
      await by("access-tab-history").click();
      await visible(by("sessions-row-" + sid));
      assert.match(
        await by("sessions-row-" + sid).innerText(),
        /已撤销·待确认/,
      );
      await shots("session-revoked-320");
      await host("outcome", {
        session_id: sid,
        kind: "session",
        subject_id: sid,
        result: "stopped",
      });
      await refresh();
      await by("sessions-row-" + sid)
        .locator(".n-tag")
        .getByText("主机报告停止", { exact: true })
        .waitFor();
      await shots("session-stopped-320");
      await by("theme-mode-toggle").click();
      await p.waitForFunction(
        () => document.documentElement.dataset.theme === "dark",
      );
      await shots("session-dark-320");
      await nav("notifications", true);
      await visible(p.getByText("Bark", { exact: true }).first());
      assert.equal(outbound.length, 0);
      await nav("audit", true);
      await visible(p.getByText("审计记录", { exact: true }).first());
      await shots("audit-dark-320");
      await by("user-menu").click();
      await by("logout").click();
      await visible(by("login-password"));
      assert.equal(
        (await ctx.request.get(origin + admin + "sessions")).status(),
        401,
      );
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(outbound, []);
      console.log(
        "PASS actual local Hub/D1: device trust, Agent key, exact session/directory policies, signed session+directory+fixed command requests, one-shot consumption, force-close control state, mobile views, logout; no fixture source or external push.",
      );
    } finally {
      await ctx?.close();
      await chrome?.close();
      if (server) {
        server.closeAllConnections();
        if (server.listening) await new Promise((r) => server.close(r));
      }
      await mf?.dispose();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
