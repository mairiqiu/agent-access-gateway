// Opt-in browser test: real Chromium, local workerd/D1, real Go fixture CLI.
// Build UI and dedicated fixture binary before running this script.
// AAG_PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs (optional)
// AAG_BROWSER=/absolute/path/to/chromium AAG_E2E_BIN=./bin/aag-fixture
// AAG_SCREENSHOTS=/outside/repository/screenshots is optional. Only synthetic,
// non-secret pages are captured. Local fixture resources are never deployed.
// Explicit preview mode ONLY: AAG_PREVIEW_ORIGIN=https://agent-access-gateway-preview-<run>-<attempt>.<account>.workers.dev
// AAG_PREVIEW_PASSWORD_FILE=/absolute/private/temporary/file (mode 0600).
// The endpoint must be a dedicated disposable Worker and isolated D1. This
// script will mutate the preview via normal UI/CLI operations, never deploy it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, open, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { emulator, migrate } from "./fixture.mjs";
import { checkedPreviewOrigin } from "./preview-origin.mjs";

const binary = process.env.AAG_E2E_BIN;
const browserBinary = process.env.AAG_BROWSER;
const rawPreviewOrigin = process.env.AAG_PREVIEW_ORIGIN;
const previewPasswordFile = process.env.AAG_PREVIEW_PASSWORD_FILE;
const previewRequested =
  rawPreviewOrigin !== undefined || previewPasswordFile !== undefined;
// Do not retain diagnostic screenshots from an external preview. Local-only
// synthetic screenshots remain available.
const screenshotDir = previewRequested
  ? undefined
  : process.env.AAG_SCREENSHOTS;
async function readPreviewPassword(file) {
  if (
    !file ||
    !path.isAbsolute(file) ||
    constants.O_NOFOLLOW === undefined ||
    typeof process.getuid !== "function"
  )
    throw Error(
      "preview password requires a private absolute file on the Linux runner",
    );
  const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await f.stat();
    if (
      !st.isFile() ||
      st.uid !== process.getuid() ||
      (st.mode & 0o077) !== 0 ||
      st.size < 16 ||
      st.size > 512
    )
      throw Error("unsafe preview password file");
    const raw = await f.readFile({ encoding: "utf8" });
    const password = raw.replace(/\r?\n$/, "");
    if (
      password.length < 16 ||
      password.length > 128 ||
      Buffer.byteLength(password) > 256 ||
      /[\r\n\0]/.test(password)
    )
      throw Error("invalid disposable preview password");
    return password;
  } finally {
    await f.close();
  }
}
test("preview target guard rejects arbitrary, production and malformed origins without networking", () => {
  const good = "https://agent-access-gateway-preview-123-1.example.workers.dev";
  assert.equal(checkedPreviewOrigin(good), good);
  assert.equal(checkedPreviewOrigin(good + "/"), good);
  for (const bad of [
    null,
    "",
    "https://agent-access-gateway.example.workers.dev",
    "https://example.org",
    "http://agent-access-gateway-preview-123-1.example.workers.dev",
    "https://agent-access-gateway-preview.example.workers.dev",
    good + ":443",
    good + "/unexpected",
    good + "?x=1",
    good + "#x",
    good + ".example",
    "https://a@" + good.slice(8),
    "https://agent-access-gateway-preview-123-1.a.b.workers.dev",
    good + "\n",
    "https://127.0.0.1:8787",
  ])
    assert.throws(() => checkedPreviewOrigin(bad));
});

const secret = () => randomBytes(32).toString("base64url");
const timeout = 12000;

function run(prog, args, env = {}, input = "") {
  return new Promise((resolve, reject) => {
    const p = spawn(prog, args, {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 20000,
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (v) => (out += v));
    p.stderr.on("data", (v) => (err += v));
    p.stdin.on("error", () => {});
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(input);
  });
}
const ok = async (cmd) => {
  const r = await cmd;
  assert.equal(r.code, 0, r.err);
  return r.out;
};
const id = (p, name) => p.getByTestId(name);
async function visible(locator) {
  await locator.waitFor({ state: "visible", timeout });
}
async function hidden(locator) {
  await locator.waitFor({ state: "hidden", timeout });
}
async function checkBrand(page) {
  const brand = id(page, "brand-logo");
  await visible(brand);
  const base = new URL(page.url()).pathname.replace(/\/$/, "");
  assert.equal(await brand.getAttribute("src"), base + "/logo.svg");
  await page.waitForFunction(() => {
    const logo = document.querySelector('[data-testid="brand-logo"]');
    return logo?.complete && logo.naturalWidth > 0;
  });
  assert.equal(
    await page.locator('link[rel="icon"]').getAttribute("href"),
    base + "/favicon.svg",
  );
}
async function checkLoginPage(page) {
  await checkBrand(page);
  await visible(id(page, "login-password"));
  await visible(page.getByRole("heading", { name: "管理员登录", exact: true }));
  await visible(id(page, "login-submit"));
  for (const copy of [
    "控制设备访问与审批，不转发 SSH 或操作数据。",
    "独立设备身份 · 最小权限 · 可撤销授权",
  ]) {
    assert.equal(await page.getByText(copy, { exact: true }).count(), 0);
  }
}
async function responseTo(page, route, action) {
  const base = new URL(page.url()).pathname.replace(/\/$/, "");
  const wait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === base + route &&
      r.request().method() === "POST",
    { timeout },
  );
  await action();
  return wait;
}
async function nav(page, name, mobile = false) {
  const item = id(page, (mobile ? "mobile-nav-" : "nav-") + name);
  if (mobile) {
    await visible(id(page, "mobile-menu-toggle"));
    await id(page, "mobile-menu-toggle").tap();
  }
  await visible(item);
  if (mobile) {
    await item.tap();
    await hidden(item);
  } else {
    await item.click();
  }
}
async function snap(page, file) {
  if (!screenshotDir || new URL(page.url()).pathname !== "/console") return;
  const resolved = path.resolve(screenshotDir);
  assert(
    !resolved.startsWith(process.cwd() + path.sep) &&
      resolved !== process.cwd(),
    "keep browser screenshots outside source tree",
  );
  // Never capture a page displaying a plaintext password or a live enrollment token.
  assert(!(await id(page, "enrollment-code").isVisible()));
  const pw = id(page, "login-password");
  if (await pw.isVisible())
    assert.equal(
      await pw.inputValue(),
      "",
      "password must not appear in screenshots",
    );
  await mkdir(resolved, { recursive: true });
  await page.screenshot({
    path: path.join(resolved, file),
    fullPage: false,
    animations: "disabled",
  });
}

for (const consolePath of previewRequested
  ? ["/console"]
  : ["/console", "/fixture-private-42"])
  test(
    "actual browser (" +
      consolePath +
      "): password and device enrollment, signed SSH approval/revoke/deny, audit, responsive UI and logout",
    { timeout: 180000 },
    async () => {
      assert(binary, "set AAG_E2E_BIN to an aagfixture build");

      if (previewRequested && (!rawPreviewOrigin || !previewPasswordFile))
        throw Error("preview needs both origin and password file");
      const previewOrigin = previewRequested
        ? checkedPreviewOrigin(rawPreviewOrigin)
        : null;
      const password = previewOrigin
        ? await readPreviewPassword(previewPasswordFile)
        : secret();
      const module = process.env.AAG_PLAYWRIGHT_MODULE
        ? await import(
            pathToFileURL(path.resolve(process.env.AAG_PLAYWRIGHT_MODULE)).href
          )
        : await import("playwright-core");
      const dir = await mkdtemp(path.join(os.tmpdir(), "aag-ui-e2e-"));
      let chrome, mf, context, db;
      const notificationCalls = [];
      const calls = [],
        errors = [],
        external = [];
      try {
        let origin = previewOrigin;
        if (!origin) {
          mf = emulator(
            password,
            consolePath === "/console"
              ? {}
              : {
                  ADMIN_PATH: { type: "text", value: consolePath },
                },
            async (req) => {
              notificationCalls.push({
                host: new URL(req.url).hostname,
                body: await req.text(),
              });
              return Response.json({ code: 200, ok: true });
            },
          );
          origin = (await mf.ready).origin;
          assert.equal(new URL(origin).hostname, "127.0.0.1");
          db = await mf.getD1Database("DB");
          await migrate(db);
        }
        chrome = await module.chromium.launch({
          ...(browserBinary ? { executablePath: browserBinary } : {}),
          headless: true,
          args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--no-proxy-server",
          ],
        });
        context = await chrome.newContext({
          viewport: { width: 1440, height: 980 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          deviceScaleFactor: 1,
          hasTouch: true,
        });
        await context.route("**/*", (route) => {
          const u = new URL(route.request().url());
          if (
            u.origin === origin ||
            u.protocol === "data:" ||
            u.protocol === "blob:"
          )
            return route.continue();
          external.push(u.origin);
          return route.abort();
        });
        const page = await context.newPage();
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (msg) => {
          if (
            msg.type() === "error" &&
            /Content Security Policy|Refused to|Uncaught/i.test(msg.text())
          )
            errors.push(msg.text().slice(0, 250));
        });
        page.on("response", (r) => {
          if (new URL(r.url()).origin === origin)
            calls.push([new URL(r.url()).pathname, r.status()]);
        });
        const landing = await page.goto(origin + "/", {
          waitUntil: "networkidle",
        });
        assert.equal(landing.status(), 200);
        assert.equal(await page.title(), "Neon Swarm");
        assert.equal(
          await page.locator('iframe[sandbox="allow-scripts"]').count(),
          1,
        );
        assert.equal(await page.locator("a,script,form").count(), 0);
        for (const old of [
          "/auth/status",
          "/ui.js",
          "/admin/state",
          ...(consolePath === "/console" ? [] : ["/console"]),
        ]) {
          assert.equal((await page.goto(origin + old)).status(), 404);
        }
        await page.goto(origin + consolePath, { waitUntil: "networkidle" });
        await checkLoginPage(page);
        await hidden(id(page, "nav-approvals"));
        await snap(page, "login-desktop.png");
        for (const width of [390, 320]) {
          await page.setViewportSize({ width, height: 844 });
          await checkLoginPage(page);
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          );
          await snap(page, "login-" + width + ".png");
        }
        await id(page, "theme-mode-toggle").click();
        await page.waitForFunction(
          () => document.documentElement.dataset.theme === "dark",
        );
        await checkBrand(page);
        assert.equal(
          await id(page, "brand-logo").evaluate(
            (el) => getComputedStyle(el).backgroundColor,
          ),
          "rgb(255, 255, 255)",
        );
        await snap(page, "login-dark-320.png");
        await id(page, "theme-mode-toggle").click();
        await id(page, "theme-mode-toggle").click();
        await page.waitForFunction(
          () => document.documentElement.dataset.theme === "light",
        );
        await page.setViewportSize({ width: 1440, height: 980 });
        const login = async (pw) =>
          responseTo(page, "/auth/login", async () => {
            await id(page, "login-password").fill(pw);
            await id(page, "login-submit").click();
          });
        assert.equal((await login(secret())).status(), 401);
        await visible(id(page, "login-note"));
        await visible(id(page, "login-password"));
        assert.equal((await login(password)).status(), 200);
        await visible(id(page, "nav-approvals"));
        await hidden(id(page, "login-password"));
        await checkBrand(page);
        const browserSession = (await context.cookies()).find(
          (x) => x.name === "__Host-aag",
        );
        assert(
          browserSession?.secure &&
            browserSession?.httpOnly &&
            browserSession.sameSite === "Strict",
          "browser must accept protected cookie",
        );
        assert.equal(
          await page.evaluate(() => document.cookie.includes("__Host-aag")),
          false,
        );
        assert.equal(
          await page.evaluate(
            (pw) =>
              [
                ...Object.values(localStorage),
                ...Object.values(sessionStorage),
              ].some((s) => s.includes(pw)),
            password,
          ),
          false,
        );
        // Even with an actual HttpOnly owner cookie in this isolated
        // browser, the public game cannot read it, persisted UI preferences,
        // the top-level document or any authenticated management state.
        await page.goto(origin + "/", { waitUntil: "networkidle" });
        const arcade = page
          .frames()
          .find((f) => f.url().endsWith("/.arcade/neon"));
        assert(arcade, "public game frame");
        await arcade
          .locator("#play-btn")
          .waitFor({ state: "visible", timeout });
        assert.deepEqual(
          await arcade.evaluate(() => {
            const denied = (fn) => {
              try {
                fn();
                return false;
              } catch (e) {
                return e.name === "SecurityError";
              }
            };
            return {
              origin: self.origin,
              cookie: denied(() => document.cookie),
              storage: denied(() => localStorage.length),
              parent: denied(() => parent.document.title),
            };
          }),
          { origin: "null", cookie: true, storage: true, parent: true },
        );
        await page.goto(origin + consolePath, { waitUntil: "networkidle" });
        await visible(id(page, "nav-approvals"));
        await hidden(id(page, "login-password"));
        // Authentic Soybean theme controls must work with the real nonce policy.
        // Persist cosmetic settings only, then exercise OS dark/light changes.
        await id(page, "desktop-sider-toggle").click();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="sidebar-container"]')?.dataset
              .collapsed === "true",
        );
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="sidebar-container"]')
              ?.getBoundingClientRect().width <= 67,
        );
        await id(page, "desktop-sider-toggle").click();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="sidebar-container"]')?.dataset
              .collapsed === "false",
        );
        await visible(id(page, "nav-approvals"));
        const assertTheme = async (mode) => {
          await page.waitForFunction(
            (expected) => document.documentElement.dataset.theme === expected,
            mode,
            { timeout },
          );
          assert.equal(
            await page.evaluate(
              () => getComputedStyle(document.documentElement).colorScheme,
            ),
            mode,
            "native form controls and content must use the same theme",
          );
        };
        await id(page, "theme-settings").click();
        await visible(id(page, "theme-drawer"));
        await id(page, "theme-mode-dark").click();
        await assertTheme("dark");
        // Real upstream color-picker/radius settings must update nonced CSS.
        await id(page, "theme-color-primary").click();
        const swatch = page.locator(".n-color-picker-swatch").first();
        await visible(swatch);
        await swatch.click();
        await page.waitForFunction(
          () =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-primary")
              .trim() === "#3b82f6",
        );
        // The upstream Naive picker keeps its palette popover open after a
        // swatch is selected. Click the drawer title, outside that popover.
        await page.getByText("主题配置", { exact: true }).click();
        await hidden(swatch);
        const radius = id(page, "theme-radius");
        await radius.click();
        await radius.fill("10");
        await radius.press("Tab");
        await page.waitForFunction(
          () =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-radius")
              .trim() === "10px",
        );
        await snap(page, "theme-settings-dark.png");
        await id(page, "theme-settings-close").click();
        await hidden(id(page, "theme-drawer"));
        await snap(page, "dark-desktop.png");
        await page.reload({ waitUntil: "networkidle" });
        await visible(id(page, "nav-approvals"));
        await assertTheme("dark");
        assert.equal(
          await page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-primary")
              .trim(),
          ),
          "#3b82f6",
        );
        assert.equal(
          await page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-radius")
              .trim(),
          ),
          "10px",
        );
        await id(page, "theme-settings").click();
        await id(page, "theme-mode-light").click();
        await assertTheme("light");
        await id(page, "theme-mode-auto").click();
        await page.emulateMedia({ colorScheme: "dark" });
        await assertTheme("dark");
        await page.emulateMedia({ colorScheme: "light" });
        await assertTheme("light");
        await id(page, "theme-reset").click();
        await assertTheme("light");
        await page.waitForFunction(
          () =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-primary")
              .trim() === "#646cff" &&
            getComputedStyle(document.documentElement)
              .getPropertyValue("--aag-theme-radius")
              .trim() === "6px",
        );
        await id(page, "theme-settings-close").click();
        await hidden(id(page, "theme-drawer"));
        // A local-only real-browser round trip using an outbound provider mock.
        // Never save credentials or send messages on a cloud preview.
        if (!previewOrigin) {
          await nav(page, "notifications");
          for (const p of ["telegram", "pushplus", "serverchan", "bark"])
            await id(page, "notify-select-" + p).click();
          const saved = secret();
          await visible(id(page, "bark-server"));
          await snap(page, "notifications-desktop.png");
          await id(page, "bark-server").fill("https://bark.owner-fixture.dev");
          await id(page, "notify-key").fill(saved);
          await id(page, "notify-enabled").click();
          await id(page, "bark-approval-link").click();
          await id(page, "bark-link-origin").fill(
            "https://gateway.owner-fixture.dev",
          );
          assert.equal(
            (
              await responseTo(page, "/admin/notifications", () =>
                id(page, "notify-save").click(),
              )
            ).status(),
            200,
          );
          await visible(id(page, "notify-feedback"));
          assert.equal(await id(page, "notify-key").inputValue(), "");
          assert.equal(notificationCalls.length, 0);
          assert.equal(
            (
              await responseTo(page, "/admin/notifications", () =>
                id(page, "notify-test").click(),
              )
            ).status(),
            200,
          );
          assert.equal(notificationCalls.length, 1);
          assert.equal(notificationCalls[0].host, "bark.owner-fixture.dev");
          assert.equal(JSON.parse(notificationCalls[0].body).device_key, saved);
          assert.equal(
            JSON.parse(notificationCalls[0].body).url,
            "https://gateway.owner-fixture.dev" + consolePath,
          );
        }
        // Register an ephemeral OpenSSH identity from this fixture only.
        const key = path.join(dir, "fixture-key");
        await ok(
          run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]),
        );
        const pub = (await readFile(key + ".pub", "utf8")).trim();
        const wire = pub.split(" ")[1];
        await nav(page, "agents");
        await id(page, "agent-add").click();
        await id(page, "agent-id").fill("demo-agent");
        await id(page, "agent-public-key").fill(pub);
        assert.equal(
          (
            await responseTo(page, "/admin/agent", () =>
              id(page, "agent-save").click(),
            )
          ).status(),
          201,
        );
        await visible(id(page, "agent-demo-agent"));
        await snap(page, "agents-desktop.png");
        await nav(page, "devices");
        assert(
          (await id(page, "pairing-status").innerText()).includes("未启用"),
        );
        assert.equal(await id(page, "device-legacy").count(), 0);
        assert.equal(await page.getByText(/兼容旧设备/).count(), 0);
        const pairWrites = () =>
          calls.filter(([path]) => path.endsWith("/admin/pair-settings"))
            .length;
        const previousWrites = pairWrites();
        // The owner can still enter their own code, and cancel confirmation.
        await id(page, "pair-settings").click();
        await id(page, "pair-code").fill(secret());
        await id(page, "pair-save").click();
        await visible(id(page, "confirm-action"));
        assert.equal(pairWrites(), previousWrites);
        await id(page, "cancel-action").click();
        await hidden(id(page, "confirm-action"));
        await id(page, "pair-settings").click();
        assert.equal(await id(page, "pair-code").inputValue(), "");
        await id(page, "pair-generate").click();
        const firstCode = await id(page, "pair-code").inputValue();
        assert(/^[A-Za-z0-9_-]{24}$/.test(firstCode));
        await id(page, "pair-generate").click();
        const joinCode = await id(page, "pair-code").inputValue();
        assert(/^[A-Za-z0-9_-]{24}$/.test(joinCode));
        assert(firstCode !== joinCode);
        assert.equal(pairWrites(), previousWrites);
        // The isolated Chromium profile exercises the same button as the owner.
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin,
        });
        await id(page, "pair-copy").click();
        await visible(id(page, "pair-code-feedback"));
        await page.waitForFunction(() =>
          document
            .querySelector('[data-testid="pair-code-feedback"]')
            ?.innerText.includes("已复制"),
        );
        assert(
          await page.evaluate(
            (code) =>
              navigator.clipboard.readText().then((value) => value === code),
            joinCode,
          ),
        );
        // Clear the fixture clipboard, not the user's device.
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await id(page, "pair-save").click();
        assert.equal(pairWrites(), previousWrites);
        await visible(id(page, "confirm-action"));
        assert.equal(
          (
            await responseTo(page, "/admin/pair-settings", () =>
              id(page, "confirm-action").click(),
            )
          ).status(),
          200,
        );
        await hidden(id(page, "confirm-action"));
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="pairing-status"]')
              ?.innerText === "已启用",
        );
        assert.equal(
          await page.evaluate(
            (code) =>
              [
                ...Object.values(localStorage),
                ...Object.values(sessionStorage),
              ].some((s) => s.includes(code)),
            joinCode,
          ),
          false,
        );
        async function addDevice(name, allow = true) {
          await id(page, "device-tab-pending").click();
          await visible(id(page, "device-pending-list"));
          await hidden(id(page, "device-capacity"));
          for (const control of [
            "device-cli-help",
            "device-command-name",
            "device-register-command",
            "device-copy-command",
          ]) {
            assert.equal(await id(page, control).count(), 0);
          }
          const env = { AAG_FIXTURE_CONFIG: path.join(dir, name + ".json") };
          const args = [
            "register",
            "--origin",
            origin,
            "--device",
            name,
            "--wait=0",
            "--code-stdin",
          ];
          const submitted = await ok(run(binary, args, env, joinCode + "\n"));
          const pair = /fingerprint: SHA256:([a-f0-9]{64})/.exec(
            submitted,
          )?.[1];
          assert(pair, "CLI emits local fingerprint");
          assert(!submitted.includes(joinCode));
          await assert.rejects(readFile(env.AAG_FIXTURE_CONFIG, "utf8"), {
            code: "ENOENT",
          });
          await page.goto(origin + consolePath + "#pair=" + pair);
          await visible(id(page, "approval-link-notice"));
          const row = id(page, "device-pair-" + pair);
          await visible(row);
          assert((await row.innerText()).includes("SHA256:" + pair));
          assert(
            (await row.getAttribute("class")).includes("notification-focus"),
          );
          await hidden(id(page, "confirm-action"));
          assert.equal(await row.evaluate((tr) => tr.tagName), "TR");
          if (name === "demo-nas") {
            await snap(page, "devices-pending-desktop.png");
            await page.setViewportSize({ width: 390, height: 844 });
            await visible(row);
            await visible(id(page, "mobile-menu-toggle"));
            await page.waitForFunction(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
              undefined,
              { timeout },
            );
            await snap(page, "devices-pending-mobile.png");
            await page.setViewportSize({ width: 1440, height: 980 });
          }
          await row.getByTestId(allow ? "pair-allow" : "pair-deny").click();
          await visible(id(page, "confirm-action"));
          assert(
            (await page.locator("body").innerText()).includes("SHA256:" + pair),
          );
          assert.equal(
            (
              await responseTo(page, "/admin/pair-decision", () =>
                id(page, "confirm-action").click(),
              )
            ).status(),
            200,
          );
          await hidden(id(page, "confirm-action"));
          if (!allow) {
            assert.notEqual((await run(binary, args, env)).code, 0);
            await assert.rejects(readFile(env.AAG_FIXTURE_CONFIG, "utf8"), {
              code: "ENOENT",
            });
            return env;
          }
          const claimed = await ok(run(binary, args, env));
          assert(claimed.includes("device registered: " + name));
          await assert.rejects(
            readFile(env.AAG_FIXTURE_CONFIG + ".pending", "utf8"),
            { code: "ENOENT" },
          );
          const data = JSON.parse(
            await readFile(env.AAG_FIXTURE_CONFIG, "utf8"),
          );
          assert.match(data.credential, /^[A-Za-z0-9_-]{43}$/);
          assert.notEqual(data.credential, joinCode);
          await id(page, "device-tab-trusted").click();
          await visible(id(page, "device-" + name));
          await hidden(id(page, "device-pending-list"));
          await id(page, "refresh").click();
          await visible(id(page, "device-" + name));
          await hidden(id(page, "device-pending-list"));
          return env;
        }
        const env = await addDevice("demo-vps");
        const second = await addDevice("demo-nas");
        assert.equal(
          await id(page, "device-demo-nas").evaluate((tr) => tr.tagName),
          "TR",
        );
        await snap(page, "devices-trusted-desktop.png");
        await page.setViewportSize({ width: 390, height: 844 });
        await visible(id(page, "device-demo-nas"));
        await visible(id(page, "mobile-menu-toggle"));
        await page.waitForFunction(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
          undefined,
          { timeout },
        );
        await snap(page, "devices-trusted-mobile.png");
        await page.setViewportSize({ width: 1440, height: 980 });
        await addDevice("demo-denied", false);
        const lookup = (deviceEnv) =>
          run(binary, ["lookup", "agent", "ssh-ed25519", wire], deviceEnv);
        assert.notEqual((await lookup(env)).code, 0);
        const request = async (name, action = "login") => {
          const out = await ok(
            run(binary, [
              "request",
              "--origin",
              origin,
              "--agent",
              "demo-agent",
              "--device",
              name,
              "--action",
              action,
              "--identity",
              key,
            ]),
          );
          const match = /^request ([a-f0-9]{64}): pending\s*$/.exec(out);
          assert(match);
          return "grant-" + match[1];
        };
        const firstGrant = await request("demo-vps");
        const secondGrant = await request("demo-nas");
        // A cold deep-link must present the real login first, fetch no
        // protected focus metadata and never trigger a mutation until clicked.
        const fresh = await chrome.newContext({
          viewport: { width: 390, height: 844 },
          locale: "zh-CN",
          hasTouch: true,
        });
        try {
          const linkPage = await fresh.newPage(),
            watched = [];
          linkPage.on("request", (r) =>
            watched.push([new URL(r.url()).pathname, r.method()]),
          );
          await linkPage.goto(
            origin + consolePath + "#grant=" + firstGrant.slice(6),
          );
          await checkLoginPage(linkPage);
          await snap(linkPage, "login-mobile.png");
          await hidden(id(linkPage, firstGrant));
          assert(!watched.some(([p]) => p.endsWith("/admin/focus")));
          await id(linkPage, "login-password").fill(password);
          await id(linkPage, "login-submit").click();
          await visible(id(linkPage, firstGrant));
          await visible(id(linkPage, "approval-link-notice"));
          assert(
            (await id(linkPage, firstGrant).getAttribute("class")).includes(
              "notification-focus",
            ),
          );
          await hidden(id(linkPage, "confirm-action"));
          assert(
            !watched.some(
              ([p, m]) => p.endsWith("/admin/decision") && m === "POST",
            ),
          );
          await linkPage.goto(origin + consolePath + "#grant=bad%2Fabsolute");
          await hidden(id(linkPage, "approval-link-notice"));
          await hidden(id(linkPage, "confirm-action"));
        } finally {
          await fresh.close();
        }
        await nav(page, "approvals");
        await id(page, "refresh").click();
        await visible(id(page, firstGrant));
        await visible(id(page, secondGrant));
        await snap(page, "approval-desktop.png");
        async function decision(grant, action) {
          const row = id(page, grant);
          await visible(row);
          await row.getByTestId("grant-" + action).click();
          await visible(id(page, "confirm-action"));
          assert.equal(
            (
              await responseTo(page, "/admin/decision", () =>
                id(page, "confirm-action").click(),
              )
            ).status(),
            200,
          );
          await hidden(id(page, "confirm-action"));
        }
        // Cancel once: opening a dialog must not itself change any permission.
        await id(page, firstGrant).getByTestId("grant-allow").click();
        await visible(id(page, "cancel-action"));
        await id(page, "cancel-action").click();
        assert.notEqual((await lookup(env)).code, 0);
        await decision(firstGrant, "allow");
        assert.equal((await lookup(env)).code, 0);
        assert.notEqual((await lookup(second)).code, 0);
        // Privileged demonstration is a separate typed approval, never SSH login
        // authority by itself. Real signed request and browser confirmation lead
        // to exactly one consume at the isolated D1-backed device endpoint.
        const rootGrant = await request("demo-vps", "root-status");
        await id(page, "refresh").click();
        await visible(id(page, rootGrant));
        assert(
          (await id(page, rootGrant).innerText()).includes("单次特权验证"),
        );
        await decision(rootGrant, "allow");
        const dcfg = JSON.parse(await readFile(env.AAG_FIXTURE_CONFIG, "utf8"));
        const devicePost = (p, data) =>
          fetch(origin + p, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(timeout),
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + dcfg.credential,
            },
            body: JSON.stringify({ device: "demo-vps", ...data }),
          });
        const consumed = await devicePost("/api/consume", {
          action: "root-status",
        });
        assert.equal(consumed.status, 200);
        const { id: actionId } = await consumed.json();
        assert.equal("grant-" + actionId, rootGrant);
        assert.equal(
          (await devicePost("/api/consume", { action: "root-status" })).status,
          204,
        );
        assert.equal(
          (await devicePost("/api/result", { id: actionId, success: true }))
            .status,
          200,
        );
        await id(page, "refresh").click();
        await visible(id(page, rootGrant));
        await id(page, rootGrant)
          .getByText("已消耗", { exact: true })
          .waitFor({ state: "visible", timeout });
        await id(page, rootGrant)
          .getByRole("cell", { name: "ok", exact: true })
          .waitFor({ state: "visible", timeout });
        await decision(firstGrant, "revoke");
        assert.notEqual((await lookup(env)).code, 0);
        await page.setViewportSize({ width: 390, height: 844 });
        // Real mobile drawer: opens left, has an overlay, traps keyboard focus,
        // returns focus on Escape/overlay dismissal, and closes on navigation.
        const toggle = id(page, "mobile-menu-toggle");
        const mobileSidebar = id(page, "sidebar-container");
        await visible(toggle);
        await hidden(id(page, "nav-approvals"));
        await toggle.focus();
        await toggle.tap();
        await visible(mobileSidebar);
        let sidebarBox = await mobileSidebar.boundingBox();
        assert(sidebarBox && sidebarBox.x < 2 && sidebarBox.width < 390);
        await visible(id(page, "mobile-nav-approvals"));
        await checkBrand(page);
        await snap(page, "mobile-left-drawer.png");
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          assert(
            await page.evaluate(() => {
              const sidebar = document.querySelector(
                '[data-testid="sidebar-container"]',
              );
              const dialog = sidebar?.closest('[role="dialog"]');
              return !!(
                sidebar?.contains(document.activeElement) ||
                dialog?.contains(document.activeElement)
              );
            }),
            "Tab must stay within the modal navigation drawer",
          );
        }
        await page.keyboard.press("Escape");
        await hidden(mobileSidebar);
        await page.waitForFunction(
          () => document.activeElement?.dataset.testid === "mobile-menu-toggle",
        );
        await toggle.tap();
        await visible(mobileSidebar);
        sidebarBox = await mobileSidebar.boundingBox();
        assert(sidebarBox);
        await page.touchscreen.tap(388, Math.min(420, sidebarBox.y + 40));
        await hidden(mobileSidebar);
        await nav(page, "approvals", true);
        await page.setViewportSize({ width: 320, height: 720 });
        await visible(toggle);
        await toggle.click();
        await visible(mobileSidebar);
        sidebarBox = await mobileSidebar.boundingBox();
        assert(sidebarBox && sidebarBox.x < 2 && sidebarBox.width < 320);
        await page.keyboard.press("Escape");
        await hidden(mobileSidebar);
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
          "320px viewport must not overflow",
        );
        await snap(page, "mobile-320.png");
        await page.setViewportSize({ width: 390, height: 844 });
        await id(page, "theme-settings").click();
        await visible(id(page, "theme-drawer"));
        await id(page, "theme-mode-dark").click();
        await assertTheme("dark");
        await snap(page, "theme-settings-mobile.png");
        await id(page, "theme-mode-light").click();
        await id(page, "theme-settings-close").click();
        await hidden(id(page, "theme-drawer"));
        await visible(id(page, secondGrant));
        await snap(page, "approval-mobile.png");
        const mobileWidth = await page.evaluate(() => ({
          viewport: innerWidth,
          body: document.documentElement.scrollWidth,
        }));
        assert(
          mobileWidth.body <= mobileWidth.viewport + 1,
          "mobile view must not horizontally overflow",
        );
        await decision(secondGrant, "deny", true);
        assert.notEqual((await lookup(second)).code, 0);
        if (!previewOrigin) {
          await nav(page, "notifications", true);
          await visible(id(page, "notify-select-bark"));
          await visible(id(page, "bark-server"));
          assert.equal(await id(page, "bark-server").inputValue(), "");
          await id(page, "bark-official").click();
          await hidden(id(page, "bark-server"));
          assert(await id(page, "notify-test").isDisabled());
          await id(page, "bark-custom").click();
          await visible(id(page, "bark-server"));
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          );
          assert(notificationCalls.some((x) => x.body.includes("授权申请")));
        }
        // Also exercise each manager's enable/disable confirmation on mobile,
        // and verify the underlying database state as opposed to only the badge.
        for (const [section, row, control, table, ident] of [
          [
            "devices",
            "device-demo-nas",
            "device-toggle",
            "devices",
            "demo-nas",
          ],
          [
            "agents",
            "agent-demo-agent",
            "agent-toggle",
            "agents",
            "demo-agent",
          ],
        ]) {
          await nav(page, section, true);
          if (section === "devices")
            await id(page, "device-tab-trusted").click();
          for (const enabled of [0, 1]) {
            await visible(id(page, row));
            await id(page, row).getByTestId(control).click();
            await visible(id(page, "confirm-action"));
            assert.equal(
              (
                await responseTo(page, "/admin/enable", () =>
                  id(page, "confirm-action").click(),
                )
              ).status(),
              200,
            );
            await hidden(id(page, "confirm-action"));
            await id(page, row)
              .getByText(enabled ? "已启用" : "已停用", { exact: true })
              .waitFor({ state: "visible", timeout });
            if (db)
              assert.equal(
                (
                  await db
                    .prepare("SELECT enabled FROM " + table + " WHERE id=?")
                    .bind(ident)
                    .first()
                ).enabled,
                enabled,
              );
          }
        }
        await nav(page, "devices", true);
        await id(page, "device-tab-trusted").click();
        const disabledRow = id(page, "device-demo-nas");
        await disabledRow.getByTestId("device-toggle").click();
        await visible(id(page, "confirm-action"));
        assert.equal(
          (
            await responseTo(page, "/admin/enable", () =>
              id(page, "confirm-action").click(),
            )
          ).status(),
          200,
        );
        await hidden(id(page, "confirm-action"));
        await disabledRow.getByTestId("device-remove").click();
        await visible(id(page, "confirm-action"));
        assert.equal(
          (
            await responseTo(page, "/admin/device-remove", () =>
              id(page, "confirm-action").click(),
            )
          ).status(),
          200,
        );
        await hidden(disabledRow);
        // On a narrow viewport, creating an unsaved draft must not rotate the
        // existing code or change the approved devices.
        await page.setViewportSize({ width: 320, height: 720 });
        for (const t of ["device-tab-pending", "device-tab-trusted"]) {
          const box = await id(page, t).boundingBox();
          assert(box && box.x >= 0 && box.x + box.width <= 321);
        }
        await id(page, "pair-settings").click();
        const beforeMobile = pairWrites();
        await id(page, "pair-generate").click();
        const mobileDraft = await id(page, "pair-code").inputValue();
        assert(/^[A-Za-z0-9_-]{24}$/.test(mobileDraft));
        for (const selector of ["pair-generate", "pair-copy", "pair-save"]) {
          const box = await id(page, selector).boundingBox();
          assert(box && box.x >= 0 && box.x + box.width <= 321);
        }
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        await page.getByRole("button", { name: "取消", exact: true }).click();
        await hidden(id(page, "pair-generate"));
        assert.equal(pairWrites(), beforeMobile);
        await visible(id(page, "device-demo-vps"));
        await id(page, "pair-disable").click();
        await visible(id(page, "confirm-action"));
        assert.equal(
          (
            await responseTo(page, "/admin/pair-settings", () =>
              id(page, "confirm-action").click(),
            )
          ).status(),
          200,
        );
        await hidden(id(page, "confirm-action"));
        await visible(id(page, "device-demo-vps"));
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="pairing-status"]')
              ?.innerText === "未启用",
        );
        await nav(page, "audit", true);
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("revoked") ||
            document.body.innerText.includes("撤销"),
          {},
          { timeout },
        );
        await snap(page, "audit-mobile.png");
        await page.setViewportSize({ width: 1440, height: 980 });
        await nav(page, "audit");
        await snap(page, "audit-desktop.png");
        await id(page, "user-menu").click();
        await visible(id(page, "logout"));

        assert.equal(
          (
            await responseTo(page, "/auth/logout", () =>
              id(page, "logout").click(),
            )
          ).status(),
          200,
        );
        await visible(id(page, "login-password"));
        await hidden(id(page, "nav-approvals"));
        // Wrong login remains locked, and real login endpoint eventually throttles.
        let limited = false;
        for (let i = 0; i < 10; i++) {
          const r = await login(secret());
          if (r.status() === 429) {
            limited = true;
            break;
          }
          assert.equal(r.status(), 401);
          await visible(id(page, "login-note"));
        }
        assert(limited, "repeated invalid sign-in attempts must be throttled");
        await visible(id(page, "login-note"));
        assert(
          !external.length,
          "browser must not contact external addresses: " + external.join(","),
        );
        assert(!errors.length, "browser failures: " + errors.join("\n"));
        console.log(
          "UI E2E passed: real fixture password/cookie, CLI enrollment/approval/revoke/deny, owner audit, mobile no overflow, logout and throttling. " +
            calls.length +
            (previewOrigin
              ? " disposable preview responses."
              : " local responses."),
        );
      } catch (e) {
        if (errors.length)
          console.error("browser startup/errors:", errors.join("\n"));
        if (external.length)
          console.error("unexpected external origins:", external);
        console.error(
          "recent local responses:",
          JSON.stringify(calls.slice(-14)),
        );
        throw e;
      } finally {
        await context?.close();
        await chrome?.close();
        await mf?.dispose();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
