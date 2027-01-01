// Opt-in AAG2 browser acceptance. The only server is an in-process loopback
// fixture; never point this file at a Worker, NAS, VPS or real owner account.
// Build first: node scripts/build-aag2-ui.mjs --fixture
// AAG_BROWSER=/path/to/chromium node --test test/aag2-ui.fixture.e2e.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const images = resolve(dirname(root), "aag2-ui-fixture-shots");
const fixtureDir = join(root, ".aag2-ui-fixture");
const password = "aag2-fixture-demo-only";
const timeout = 12_000;
const hex = (i) => i.toString(16).padStart(32, "0");
const base = "/console";
const assetPaths = {
  "/console/ui.js": [
    "text/javascript; charset=utf-8",
    join(fixtureDir, "ui.js"),
  ],
  "/console/ui.css": ["text/css; charset=utf-8", join(fixtureDir, "ui.css")],
  "/console/logo.svg": ["image/svg+xml", join(root, "web/assets/aag-logo.svg")],
  "/console/favicon.svg": [
    "image/svg+xml",
    join(root, "web/assets/aag-favicon.svg"),
  ],
};
async function createFixtureServer() {
  const raw = await readFile(join(fixtureDir, "index.html"), "utf8");
  const assets = new Map(
    await Promise.all(
      Object.entries(assetPaths).map(async ([path, [mime, file]]) => [
        path,
        { mime, body: await readFile(file) },
      ]),
    ),
  );
  assert(
    assets.get("/console/ui.js").body.includes(password),
    "Refusing non-fixture bundle: build with --fixture first",
  );
  assert(
    raw.includes("__AAG_ADMIN_PATH__") && raw.includes("__AAG_STYLE_NONCE__"),
  );
  const csp = (nonce) =>
    "default-src 'none'; script-src 'self'; style-src 'self' 'nonce-" +
    nonce +
    "'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
  const rejected = [],
    served = [];
  const server = createServer((req, res) => {
    // Only exact anonymous static assets. Never serve or forward API calls.
    if (
      req.method !== "GET" ||
      !req.url ||
      ![base, base + "/", ...assets.keys()].includes(req.url)
    ) {
      rejected.push(req.method + " " + String(req.url).split("?")[0]);
      res.writeHead(404, { "Cache-Control": "no-store" });
      return res.end("Not found");
    }
    served.push(req.url);
    const nonce = randomBytes(18).toString("base64");
    const html = req.url === base || req.url === base + "/";
    const asset = assets.get(req.url);
    res.writeHead(200, {
      "Content-Type": html ? "text/html; charset=utf-8" : asset.mime,
      "Content-Security-Policy": csp(nonce),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(
      html
        ? raw
            .replaceAll("__AAG_ADMIN_PATH__", base)
            .replace("__AAG_STYLE_NONCE__", nonce)
        : asset.body,
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  return {
    origin,
    rejected,
    served,
    stop: () => new Promise((done) => server.close(done)),
  };
}

const id = (p, name) => p.getByTestId(name);
const show = (locator) => locator.waitFor({ state: "visible", timeout });
const hide = (locator) => locator.waitFor({ state: "hidden", timeout });
const text = (p, name) => p.getByText(name, { exact: true });
const modal = (p, title) =>
  p.locator(".n-modal").filter({ has: p.getByText(title, { exact: true }) });
async function noOverflow(p, label) {
  const { width, scroll } = await p.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert(
    scroll <= width + 1,
    label +
      ": document horizontally overflowing (" +
      scroll +
      " > " +
      width +
      ")",
  );
}
async function shot(p, width, name) {
  await noOverflow(p, name);
  await p.screenshot({
    path: join(images, width + "-" + name + ".png"),
    animations: "disabled",
  });
}
async function nav(p, page, mobile) {
  const top = id(p, (mobile ? "mobile-nav-" : "nav-") + page);
  if (mobile) await id(p, "mobile-menu-toggle").click();
  await show(top);
  await top.click();
  if (mobile) await hide(top);
}
async function openDecision(
  p,
  detailId,
  rowId,
  directId,
  label,
  title,
  mobile,
) {
  // Desktop may offer direct row buttons. Mobile opens the same record's
  // detail so every action has a complete, readable scope.
  const direct = id(p, directId);
  await show(id(p, rowId));
  if (!mobile && (await direct.count())) {
    await direct.click();
  } else {
    await id(p, detailId).click();
    const panel = modal(p, title);
    await show(panel);
    await panel.getByRole("button", { name: label, exact: true }).click();
  }
  await show(id(p, "aag2-confirm"));
  assert(
    await id(p, "aag2-confirm").isDisabled(),
    "confirmation must require explicit checkbox",
  );
}
async function confirm(p, width, name) {
  const button = id(p, "aag2-confirm");
  assert(await button.isDisabled(), "cannot confirm before checking scope");
  await shot(p, width, name);
  await id(p, "aag2-confirm-scope").click();
  assert(await button.isEnabled(), "checkbox enables exact reviewed action");
  await button.click();
  await hide(button);
}
async function closeDetail(p, title) {
  const panel = modal(p, title);
  const button = panel.getByRole("button", { name: "关闭", exact: true });
  if (await button.count()) await button.last().click();
  else await p.keyboard.press("Escape");
  await hide(panel);
}
async function focus(p, key, record) {
  await p.evaluate(
    ([key, record]) => {
      location.hash = key + "=" + record;
    },
    [key, record],
  );
}

test(
  "AAG2 local fixture: owner review, exact scopes, no remote requests",
  { timeout: 200_000 },
  async (t) => {
    await mkdir(images, { recursive: true, mode: 0o700 });
    const server = await createFixtureServer();
    let browser;
    try {
      browser = await chromium.launch({
        ...(process.env.AAG_BROWSER
          ? { executablePath: process.env.AAG_BROWSER }
          : {}),
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
        ],
      });
      for (const width of [1440, 390, 320]) {
        await t.test(width + "px", { timeout: 60_000 }, async () => {
          const mobile = width <= 700;
          const context = await browser.newContext({
            viewport: { width, height: mobile ? 844 : 980 },
            hasTouch: mobile,
            locale: "zh-CN",
            colorScheme: "light",
            reducedMotion: "reduce",
            serviceWorkers: "block",
          });
          const blocked = [],
            errors = [],
            apiRequests = [];
          await context.route("**/*", async (route) => {
            const req = route.request(),
              url = new URL(req.url());
            const allowed =
              url.origin === server.origin &&
              req.method() === "GET" &&
              !url.search &&
              [base, base + "/", ...Object.keys(assetPaths)].includes(
                url.pathname,
              );
            if (!allowed) {
              blocked.push(req.method() + " " + url.origin + url.pathname);
              return route.abort();
            }
            return route.continue();
          });
          const p = await context.newPage();
          p.setDefaultTimeout(timeout);
          p.on("pageerror", (e) => errors.push(e.message));
          p.on("console", (msg) => {
            if (msg.type() === "error") errors.push(msg.text());
          });
          p.on("request", (req) => {
            if (
              !["document", "script", "stylesheet", "image"].includes(
                req.resourceType(),
              )
            )
              apiRequests.push(
                req.method() + " " + new URL(req.url()).pathname,
              );
          });
          try {
            await p.goto(server.origin + base + "#session=" + hex(301), {
              waitUntil: "networkidle",
            });
            // A cold incoming notification may not access an account or approve.
            await show(id(p, "login-password"));
            await show(id(p, "aag2-fixture-note"));
            assert.match(
              await id(p, "aag2-fixture-note").innerText(),
              /隔离界面演示/,
            );
            assert.equal(await id(p, "aag2-dashboard").count(), 0);
            await shot(p, width, "login");
            assert(await id(p, "login-submit").isDisabled());
            await id(p, "login-password").fill(password);
            await id(p, "login-submit").click();
            await show(id(p, "aag2-dashboard"));
            // The notification can inspect details only. No approval UI or mutation
            // can be triggered until the user separately chooses an operation.
            const cold = modal(p, "会话详情");
            await show(cold);
            assert.match(await cold.innerText(), /workspace-demo-dot/);
            assert.match(await cold.innerText(), /SHA256:/);
            assert.equal(
              await cold
                .getByRole("button", { name: "批准", exact: true })
                .count(),
              0,
            );
            assert.equal(await id(p, "aag2-confirm").count(), 0);
            await closeDetail(p, "会话详情");

            await shot(p, width, "session-pending");
            const pending = "sessions-row-" + hex(301);
            await openDecision(
              p,
              "session-detail-" + hex(301),
              pending,
              "session-approve-" + hex(301),
              "批准",
              "会话详情",
              mobile,
            );
            // Unchecked and canceled Review must leave the same pending row.
            assert.match(
              await p.locator(".aag2-review").innerText(),
              /workspace-demo-dot/,
            );
            await id(p, "aag2-confirm").evaluate((b) => b.click());
            assert.equal(await id(p, "aag2-confirm").count(), 1);
            await id(p, "aag2-cancel").click();
            await hide(id(p, "aag2-confirm"));
            await show(id(p, pending));
            await openDecision(
              p,
              "session-detail-" + hex(301),
              pending,
              "session-approve-" + hex(301),
              "批准",
              "会话详情",
              mobile,
            );
            await confirm(p, width, "session-confirm");
            await hide(id(p, pending));
            await text(p, "有效许可").click();
            await show(id(p, pending));
            assert.match(await id(p, pending).innerText(), /许可有效/);
            await shot(p, width, "sessions-active");

            await nav(p, "directories", mobile);
            const ro = "directories-row-" + hex(501),
              rw = "directories-row-" + hex(502);
            await show(id(p, ro));
            await id(p, "directory-detail-" + hex(501)).click();
            let detail = modal(p, "目录许可详情");
            await show(detail);
            assert.match(
              await detail.innerText(),
              /\/srv\/aag-fixture\/documents/,
            );
            assert(
              (await detail.innerText()).includes("/aag/grants/" + hex(401)),
            );
            assert.match(await detail.innerText(), /只读 RO/);
            await shot(p, width, "directory-ro");
            await detail
              .getByRole("button", { name: "批准", exact: true })
              .click();
            await show(id(p, "aag2-confirm"));
            assert.match(
              await p.locator(".aag2-review").innerText(),
              /只读|RO/,
            );
            await confirm(p, width, "directory-confirm");
            await hide(id(p, ro));
            await text(p, "有效许可").click();
            await show(id(p, rw));
            await id(p, "directory-detail-" + hex(502)).click();
            detail = modal(p, "目录许可详情");
            await show(detail);
            assert.match(
              await detail.innerText(),
              /\/srv\/aag-fixture\/project/,
            );
            assert(
              (await detail.innerText()).includes("/aag/grants/" + hex(402)),
            );
            assert.match(await detail.innerText(), /读写 RW/);
            await shot(p, width, "directory-rw");
            await closeDetail(p, "目录许可详情");

            await nav(p, "policies", mobile);
            await show(text(p, "资源声明"));
            await show(p.getByText("示例资料目录", { exact: true }));
            await show(p.getByText("示例工作目录", { exact: true }));
            await shot(p, width, "resources");
            await id(p, "resource-policy-create").click();
            await show(modal(p, "新增资源声明"));
            await modal(p, "新增资源声明")
              .getByRole("button", { name: "取消", exact: true })
              .click();
            await hide(modal(p, "新增资源声明"));
            await text(p, "会话策略").click();
            await show(p.getByText("Dot 测试身份", { exact: true }));
            await shot(p, width, "session-policy");
            await text(p, "目录策略").click();
            await show(p.getByText("示例资料目录", { exact: true }));
            await shot(p, width, "directory-policy");

            await nav(p, "privileges", mobile);
            const command = id(p, "priv-request-" + hex(601));
            await show(command);
            await id(p, "priv-request-details-" + hex(601)).click();
            await show(id(p, "privilege-details"));
            const fixed = await id(p, "privilege-details").innerText();
            assert.match(fixed, /fixture-stat/);
            assert.match(
              await id(p, "privilege-parameters").innerText(),
              /host-private-marker/,
            );
            await shot(p, width, "fixed-command");
            // Independent contexts cover both possible owner outcomes.
            const reject = width === 390;
            await id(
              p,
              reject ? "privilege-reject" : "privilege-approve",
            ).click();
            await show(id(p, "aag2-confirm"));
            assert.match(
              await p.locator(".aag2-review").innerText(),
              /fixture-stat/,
            );
            await confirm(
              p,
              width,
              reject ? "command-reject" : "command-approve",
            );
            await hide(command);
            await id(p, "privilege-history").click();
            await show(command);
            await id(p, "privilege-tab-policies").click();
            await show(id(p, "priv-policy-" + hex(701)));
            await shot(p, width, "privilege-policy");

            await nav(p, "devices", mobile);
            const device = id(p, "device-" + hex(102));
            await show(device);
            assert.equal(await id(p, "identity-agent-add").count(), 0);
            await show(id(p, "pair-generate-open"));
            await shot(p, width, "devices");
            await focus(p, "device", hex(102));
            await show(id(p, "identity-full-fingerprint"));
            assert.match(
              await id(p, "identity-full-fingerprint").innerText(),
              /^SHA256:/,
            );
            assert.equal(
              await id(p, "identity-detail-approve").count(),
              0,
              "notification detail is read-only",
            );
            assert.equal(await id(p, "aag2-confirm").count(), 0);
            await closeDetail(p, "身份详情");
            await show(device);
            await id(p, "identity-tab-trusted").click();
            await show(id(p, "device-" + hex(101)));
            await id(p, "identity-tab-history").click();
            await show(id(p, "device-" + hex(103)));

            await nav(p, "agents", mobile);
            await show(id(p, "agent-" + hex(201)));
            await show(id(p, "identity-agent-add"));
            await shot(p, width, "agents");
            await id(p, "identity-agent-add").click();
            await show(modal(p, "添加 Agent"));
            await modal(p, "添加 Agent")
              .getByRole("button", { name: "取消", exact: true })
              .click();
            await hide(modal(p, "添加 Agent"));
            await id(p, "identity-tab-revoked").click();
            await show(id(p, "agent-" + hex(203)));
            assert.equal(await id(p, "identity-revoke").count(), 0);

            await nav(p, "notifications", mobile);
            await show(id(p, "notify-select-bark"));
            await id(p, "notify-select-bark").click();
            await show(id(p, "bark-custom"));
            await show(id(p, "bark-server"));
            await shot(p, width, "notifications");
            await id(p, "notify-select-telegram").click();
            await show(id(p, "notify-chat"));

            await nav(p, "approvals", mobile);
            await text(p, "有效许可").click();
            const running = "sessions-row-" + hex(302);
            await openDecision(
              p,
              "session-detail-" + hex(302),
              running,
              "session-revoke-" + hex(302),
              "强制结束",
              "会话详情",
              mobile,
            );
            await confirm(p, width, "session-revoke");
            await text(p, "历史").click();
            await show(id(p, running));
            const revoked = await id(p, running).innerText();
            assert.match(revoked, /已撤销.*待确认/);
            assert.doesNotMatch(revoked, /已确认结束/);
            await shot(p, width, "stop-pending");

            await nav(p, "audit", mobile);
            const auditSearch = p.getByPlaceholder("搜索已加载记录");
            await show(auditSearch);
            await auditSearch.fill("session-revoke");
            await show(p.getByText("session-revoke", { exact: true }));
            assert.equal(
              await p.getByText("session-approve", { exact: true }).count(),
              0,
            );
            await auditSearch.fill("");
            await show(p.getByText("session-approve", { exact: true }));
            await shot(p, width, "audit");

            for (let i = 0; i < 3; i++) {
              if (
                (await p.locator("html").getAttribute("data-theme")) === "dark"
              )
                break;
              await id(p, "theme-mode-toggle").click();
            }
            await p.waitForFunction(
              () => document.documentElement.dataset.theme === "dark",
              { timeout },
            );
            await shot(p, width, "dark");
            await id(p, "user-menu").click();
            await id(p, "logout").click();
            await show(id(p, "login-password"));
            assert.equal(await id(p, "aag2-dashboard").count(), 0);
            assert.deepEqual(blocked, [], "No external or API traffic allowed");
            assert.deepEqual(apiRequests, [], "Fixture runs solely in memory");
            assert.deepEqual(
              server.rejected,
              [],
              "No unexpected local request",
            );
            assert.deepEqual(errors, [], "No JavaScript/CSP errors");
          } catch (e) {
            console.log(
              "Fixture failure",
              width,
              "errors",
              errors,
              "blocked",
              blocked,
              "BODY",
              (await p.locator("body").innerText()).slice(0, 2200),
            );
            await p
              .screenshot({
                path: join(images, width + "-failure.png"),
                animations: "disabled",
              })
              .catch(() => {});
            throw e;
          } finally {
            await context.close();
          }
        });
      }
    } finally {
      await browser?.close();
      await server.stop();
    }
  },
);
