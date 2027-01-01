// TEST ONLY: a real Chromium user-interface driver. All decisions are made
// through actual visible controls and the same explicit scope checkbox as the
// owner uses. No direct mutation API (or synthesized auth/CSRF) is used here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import {
  FIXTURE,
  statePath,
  privateDirectory,
  privateJson,
  privateBytes,
  validOrigin,
  sha256,
  tlsRequest,
} from "./common.mjs";

const specs = {
  "device-approve": {
    group: "device",
    decision: "approve",
    endpoint: "devices",
  },
  "session-approve": {
    group: "session",
    decision: "approve",
    endpoint: "sessions",
  },
  "session-revoke": {
    group: "session",
    decision: "revoke",
    endpoint: "sessions",
  },
  "directory-approve": {
    group: "directory",
    decision: "approve",
    endpoint: "requests",
  },
  "directory-revoke": {
    group: "directory",
    decision: "revoke",
    endpoint: "requests",
  },
  "privilege-approve": {
    group: "privilege",
    decision: "approve",
    endpoint: "requests",
  },
  "privilege-revoke": {
    group: "privilege",
    decision: "revoke",
    endpoint: "requests",
  },
  "assert-session-stopped": {
    group: "session",
    tab: "history",
    outcome: /主机报告停止|已到期·报告停止/,
    report: /主机回执时间/,
  },
  "assert-directory-mounted": {
    group: "directory",
    tab: "current",
    outcome: /主机报告挂载/,
    report: /主机报告[\s\S]*已挂载/,
  },
  "assert-directory-removed": {
    group: "directory",
    tab: "history",
    outcome: /主机报告卸载/,
    report: /主机报告[\s\S]*已卸载/,
  },
  "assert-privilege-completed": {
    group: "privilege",
    tab: "history",
    outcome: /主机报告完成/,
    report: /报告时间/,
  },
  "assert-privilege-failed": {
    group: "privilege",
    tab: "history",
    outcome: /主机报告失败/,
    report: /报告时间/,
  },
};
const args = process.argv.slice(2);
const dir = statePath(args);
const action = args[2],
  recordId = args[3];
const spec = specs[action];
if (
  args.length !== 4 ||
  !spec ||
  typeof recordId !== "string" ||
  !/^[a-f0-9]{32}$/.test(recordId)
)
  throw Error("use --state ABSOLUTE_FIXTURE_DIR ACTION EXACT_32_HEX_ID");
privateDirectory(dir);
const ready = privateJson(dir, "ready.json"),
  owner = privateJson(dir, "browser-owner.json");
if (
  owner.fixture !== FIXTURE ||
  owner.origin !== ready.origin ||
  owner.admin_base !== "/console" ||
  typeof owner.password !== "string" ||
  !/^[A-Za-z0-9_-]{43}$/.test(owner.password) ||
  ready.ca_file !== path.join(dir, "ca.pem")
)
  throw Error("not a valid disposable browser fixture");
const origin = validOrigin(ready.origin).origin,
  base = owner.admin_base;
const ca = privateBytes(ready.ca_file);
if (sha256(ca) !== owner.ca_sha256) throw Error("fixture CA identity mismatch");
const width = Number(process.env.AAG2_BROWSER_WIDTH || 390);
if (![320, 390, 1440].includes(width))
  throw Error("fixture browser width must be 320, 390 or 1440");
const mobile = width <= 700;
const preflight = await tlsRequest(
  origin,
  ca,
  "GET",
  base,
  undefined,
  {},
  false,
);
if (
  preflight.status !== 200 ||
  !preflight.body.includes('href="/console/favicon.svg"') ||
  !preflight.headers["content-security-policy"]?.includes("script-src 'self'")
)
  throw Error("real same-origin candidate UI not available over verified TLS");

// Install the test CA in a brand-new private NSS database for this Chromium
// process only. The user's browser, global system trust and all other tasks
// retain their existing trust. Chromium must successfully verify the TLS leaf.
const browserHome = fs.mkdtempSync(
  path.join(os.tmpdir(), "aag2-private-chromium-"),
);
const nss = path.join(browserHome, ".pki", "nssdb");
fs.mkdirSync(nss, { recursive: true, mode: 0o700 });
const db = "sql:" + nss;
const env = {
  ...process.env,
  HOME: browserHome,
  XDG_CONFIG_HOME: path.join(browserHome, "config"),
  XDG_CACHE_HOME: path.join(browserHome, "cache"),
  NSS_DEFAULT_DB_TYPE: "sql",
};
const certutil = (args) =>
  execFileSync("certutil", args, { env, stdio: "ignore", timeout: 10000 });
let chrome, context, page, result;
const errors = [],
  mutations = [],
  external = [];
function fail(message) {
  throw Error(message);
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  certutil(["-N", "-d", db, "--empty-password"]);
  certutil([
    "-A",
    "-d",
    db,
    "-n",
    "AAG2 disposable loopback CA",
    "-t",
    "C,,",
    "-i",
    ready.ca_file,
  ]);
  // No ignore-certificate-errors flags, SPKI exception list, global CA install
  // or ignoreHTTPSErrors. The isolated NSS entry is the only added authority.
  chrome = await chromium.launch({
    headless: true,
    env,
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
  context = await chrome.newContext({
    viewport: { width, height: mobile ? 844 : 980 },
    hasTouch: mobile,
    isMobile: mobile,
    ignoreHTTPSErrors: false,
    acceptDownloads: false,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  await context.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) {
      external.push(u.origin);
      return route.abort();
    }
    // Allow only the specific real UI and authenticated owner API. This browser
    // cannot call simulated Host endpoints or make requests to another service.
    const p = u.pathname;
    if (
      p !== base &&
      p !== base + "/" &&
      !p.startsWith(base + "/auth/") &&
      !p.startsWith("/api/v2/admin/") &&
      ![
        base + "/ui.js",
        base + "/ui.css",
        base + "/logo.svg",
        base + "/favicon.svg",
        base + "/admin/notifications",
        "/favicon.ico",
      ].includes(p)
    ) {
      external.push("unexpected-local-path");
      return route.abort();
    }
    return route.continue();
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (m) => {
    if (
      m.type() === "error" &&
      /Content Security Policy|Uncaught|Refused to/i.test(m.text())
    )
      errors.push(m.text().slice(0, 200));
  });
  page.on("request", (req) => {
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/api/v2/admin/") && req.method() !== "GET")
      mutations.push([req.method(), p]);
  });
  const by = (t) => page.getByTestId(t);
  const visible = (l, t = 8000) => l.waitFor({ state: "visible", timeout: t });
  const exactText = (l, s) => l.getByText(s, { exact: true });
  async function nav(key) {
    if (mobile) {
      await visible(by("mobile-menu-toggle"));
      await by("mobile-menu-toggle").click();
    }
    await visible(by((mobile ? "mobile-nav-" : "nav-") + key));
    await by((mobile ? "mobile-nav-" : "nav-") + key).click();
    if (mobile) await by("mobile-nav-" + key).waitFor({ state: "hidden" });
  }
  async function refresh() {
    const wait = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/v2/admin/devices" &&
        r.request().method() === "GET",
    );
    await by("aag2-refresh").click();
    if (!(await wait).ok()) fail("browser refresh failed");
  }
  async function tab(group, which) {
    if (group === "device") {
      await by(
        "identity-tab-" + (which === "current" ? "trusted" : which),
      ).click();
    } else if (group === "privilege") {
      await by("privilege-tab-requests").click();
      await by(
        which === "pending" ? "privilege-pending" : "privilege-history",
      ).click();
    } else await by("access-tab-" + which).click();
  }
  const scopeRow = (group) =>
    by(
      {
        device: "device-",
        session: "sessions-row-",
        directory: "directories-row-",
        privilege: "priv-request-",
      }[group] + recordId,
    );
  const pageKey = {
    device: "devices",
    session: "approvals",
    directory: "directories",
    privilege: "privileges",
  };
  async function waitRow(group, expected, timeout = 35_000) {
    const until = Date.now() + timeout,
      row = scopeRow(group);
    for (;;) {
      try {
        await visible(row, 1500);
        if (!expected || expected.test(await row.innerText())) return row;
      } catch (e) {
        if (!String(e.message).includes("Timeout")) throw e;
      }
      if (Date.now() >= until)
        fail("timed out waiting for exact row and expected status");
      await refresh();
      await nap(220);
    }
  }
  const detail = () => page.locator(".aag2-detail:visible");
  async function openDetail(group, row) {
    if (group === "device") await row.getByTestId("identity-detail").click();
    else if (group === "session")
      await by("session-detail-" + recordId).click();
    else if (group === "directory")
      await by("directory-detail-" + recordId).click();
    else await by("priv-request-details-" + recordId).click();
  }
  async function capture(name) {
    const dest = process.env.AAG2_BROWSER_CAPTURES;
    if (!dest) return;
    if (!path.isAbsolute(dest) || path.resolve(dest) === "/")
      fail("invalid fixture screenshot directory");
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    if (await page.locator('input[type="password"]').count())
      fail("password may not be in screenshot");
    await page.mouse.move(2, 2);
    await nap(300);
    await page.screenshot({
      path: path.join(dest, action + "-" + recordId + "-" + name + ".png"),
      animations: "disabled",
    });
  }
  async function confirmDecision(expectedPath, scopeTerms) {
    const review = page.locator(".aag2-review:visible");
    await visible(by("aag2-confirm"));
    const actual = await review.innerText();
    if (
      !actual.includes(recordId) ||
      !scopeTerms.every((x) => actual.includes(x))
    )
      fail("approval did not show exact requested scope");
    if (await by("aag2-confirm").isEnabled())
      fail("approval enabled before explicit checkbox");
    if (mutations.length !== 0)
      fail("unexpected decision before owner confirmation");
    await capture("review");
    await by("aag2-confirm-scope").click();
    if (!(await by("aag2-confirm").isEnabled()))
      fail("owner scope check did not enable approval");
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === expectedPath &&
        r.request().method() === "POST",
    );
    await by("aag2-confirm").click();
    const res = await response;
    if (res.status() !== 200)
      fail("actual browser decision failed: HTTP " + res.status());
    const body = await res.json();
    if (body.id !== recordId || typeof body.status !== "string")
      fail("decision returned different record");
    await by("aag2-confirm").waitFor({ state: "hidden" });
    if (
      mutations.length !== 1 ||
      mutations[0][0] !== "POST" ||
      mutations[0][1] !== expectedPath
    )
      fail("unexpected scope or number of browser mutations");
    return body.status;
  }
  const login = await page.goto(origin + base, {
    waitUntil: "domcontentloaded",
  });
  if (login?.status() !== 200)
    fail("Chromium could not validate and load the real UI");
  if (await by("aag2-fixture-note").count())
    fail("fixture-only synthetic UI not allowed");
  await visible(by("login-password"));
  const mark = page.locator("img.aag-brand-logo");
  await visible(mark);
  if (!(await mark.evaluate((img) => img.complete && img.naturalWidth > 0)))
    await page.waitForFunction(() => {
      const i = document.querySelector("img.aag-brand-logo");
      return i?.complete && i.naturalWidth > 0;
    });
  await by("login-password").fill(owner.password);
  await by("login-submit").click();
  await visible(by("aag2-dashboard"));
  // The host fixture remains a separate authority. This script only reviews
  // and clicks the exact requested record in the actual authenticated UI.
  await nav(pageKey[spec.group]);
  if (spec.decision) {
    const pending = spec.decision === "approve";
    const firstTab = pending
      ? "pending"
      : spec.group === "privilege"
        ? "history"
        : "current";
    await tab(spec.group, firstTab);
    const row = await waitRow(spec.group, pending ? /待审批/ : null);
    await openDetail(spec.group, row);
    let scope = [],
      button;
    if (spec.group === "device") {
      await visible(by("identity-full-fingerprint"));
      if (
        !/^SHA256:[A-Za-z0-9+/]{43}$/.test(
          (await by("identity-full-fingerprint").innerText()).trim(),
        )
      )
        fail("device fingerprint absent");
      button = by("identity-detail-approve");
      scope = ["完整指纹", "SHA256:"];
    } else if (spec.group === "session") {
      await visible(detail());
      button = detail().getByRole("button", {
        name: pending ? "批准" : "强制结束",
        exact: true,
      });
      scope = ["工作区", "身份指纹", "许可截止"];
    } else if (spec.group === "directory") {
      await visible(detail());
      const data = await detail().innerText();
      if (
        !data.includes("宿主目录") ||
        !data.includes("/aag/grants/") ||
        !/只读 RO|读写 RW/.test(data)
      )
        fail("directory scope incomplete");
      button = detail().getByRole("button", {
        name: pending ? "批准" : "撤销",
        exact: true,
      });
      scope = ["宿主目录", "隔离区路径", "/aag/grants/", "模式", "许可截止"];
    } else {
      await visible(by("privilege-parameters"));
      const p = await by("privilege-parameters").innerText();
      if (!p.includes("host-private-marker"))
        fail("fixed operation parameter missing");
      button = by(pending ? "privilege-approve" : "privilege-revoke");
      scope = ["fixture-stat", "host-private-marker", "许可截止"];
    }
    await visible(button);
    await button.click();
    const endpoint =
      "/api/v2/admin/" + spec.endpoint + "/" + recordId + "/" + spec.decision;
    result = await confirmDecision(endpoint, scope);
    if (spec.group === "device") {
      if (result !== "trusted") fail("expected trusted device");
      await tab("device", "current");
      await waitRow("device", /已信任/);
    } else if (spec.group === "session") {
      if (result !== (pending ? "active" : "revoked"))
        fail("unexpected session status");
      await tab("session", pending ? "current" : "history");
      await waitRow(
        "session",
        pending ? /许可有效|已连接/ : /已撤销·待确认|主机报告停止/,
      );
    } else if (spec.group === "directory") {
      if (result !== (pending ? "approved" : "revoked"))
        fail("unexpected directory status");
      await tab("directory", pending ? "current" : "history");
      await waitRow(
        "directory",
        pending ? /许可有效|主机报告挂载/ : /已撤销·待确认|主机报告卸载/,
      );
    } else {
      if (result !== (pending ? "approved" : "revoked"))
        fail("unexpected command status");
      await tab("privilege", "history");
      await waitRow("privilege", pending ? /已批准/ : /已撤销/);
    }
    await capture("result");
  } else {
    await tab(spec.group, spec.tab);
    const row = await waitRow(spec.group, spec.outcome, 45_000);
    await capture("report-list");
    await openDetail(spec.group, row);
    const modal =
      spec.group === "privilege"
        ? page.locator(".n-modal:visible").last()
        : detail();
    await visible(modal);
    const report = await modal.innerText();
    if (!spec.report.test(report) || !/20\d{2}[/年-]/.test(report))
      fail("signed Host report timestamp missing in owner details");
    if (mutations.length !== 0)
      fail("asserting a Host report performed a decision");
    await capture("report-detail");
    result = "reported";
  }
  if (errors.length || external.length)
    fail("browser UI/security errors or unexpected network calls");
  console.log(
    "PASS Chromium owner UI " +
      action +
      " " +
      recordId +
      " → " +
      result +
      " (verified fixture CA; actual UI controls; " +
      mutations.length +
      " approval mutations)",
  );
} catch (e) {
  // The generated fixture password is never printed even on a Playwright fill
  // failure. This helper never receives an actual owner account password.
  const msg = String(e?.message || "browser acceptance failed").replaceAll(
    owner.password,
    "[fixture-secret]",
  );
  console.error(
    "FAIL actual browser owner UI " + action + ": " + msg.slice(0, 1000),
  );
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  await chrome?.close().catch(() => {});
  fs.rmSync(browserHome, { recursive: true, force: true });
}
