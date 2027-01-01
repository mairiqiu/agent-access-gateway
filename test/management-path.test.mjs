import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { emulator, migrate, options, loginOwner, browser } from "./fixture.mjs";
const origin = "https://fixture.example";
const token = () => randomBytes(32).toString("base64url");
const setting = (path) => ({ ADMIN_PATH: { type: "text", value: path } });
async function generic404(fetcher, path, body, session = null) {
  const r = await fetcher(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined
        ? {}
        : { "Content-Type": "application/json", Origin: origin }),
      ...(session
        ? { Cookie: session.cookie, "X-AAG-CSRF": session.csrf }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
  });
  assert.equal(r.status, 404, path);
  assert(!r.headers.has("set-cookie") && !r.headers.has("location"));
  assert.deepEqual(await r.json(), { error: "not found" });
}
test("generic root and retired routes; custom console replaces default, keeps approved sessions and all owner protections", async () => {
  const pw = token(),
    custom = "/my-private-panel_84";
  const mf = emulator(pw);
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const get = mf.dispatchFetch.bind(mf);
    const landing = await get(origin + "/");
    assert.equal(landing.status, 200);
    const root = await landing.text();
    assert.match(root, /<title>Neon Swarm<\/title>/);
    assert(
      !/admin|console|agent|auth|<script|href=|version|configured|password/i.test(
        root,
      ),
    );
    assert.equal((await get(origin + "/", { method: "HEAD" })).status, 200);
    for (const route of [
      "/auth/status",
      "/auth/login",
      "/auth/logout",
      "/admin/state",
      "/ui.js",
      "/ui.css",
      "/logo.svg",
      "/favicon.svg",
      "/favicon.ico",
      "/unknown",
      "/console-other",
    ])
      await generic404(get, route);
    // An obsolete login endpoint must not consume rate quota, initialize keys,
    // set cookies or create an audit record even with the right password.
    await generic404(get, "/auth/login", { password: pw });
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM server_keys").first()).n,
      0,
    );
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM owner_attempts").first()).n,
      0,
    );
    const old = await loginOwner(get, origin, pw);
    const home = await get(origin + "/console");
    assert.equal(home.status, 200);
    const consoleHtml = await home.text();
    assert(consoleHtml.includes('src="/console/ui.js"'));
    assert(consoleHtml.includes('href="/console/favicon.svg"'));
    assert.match(home.headers.get("Content-Security-Policy"), /img-src 'self'/);
    for (const path of ["/logo.svg", "/favicon.svg"]) {
      const logo = await get(origin + "/console" + path);
      assert.equal(logo.status, 200);
      assert.equal(logo.headers.get("Content-Type"), "image/svg+xml");
      assert.match(await logo.text(), /fill="#111553"/);
    }
    await mf.setOptions(options(pw, setting(custom)));
    assert.equal(await (await get(origin + "/")).text(), root);
    for (const route of [
      "/console",
      "/console/",
      "/console/ui.js",
      "/console/ui.css",
      "/console/logo.svg",
      "/console/favicon.svg",
      "/console/auth/status",
      "/console/admin/state",
      "/auth/status",
      "/admin/state",
    ])
      await generic404(get, route, undefined, old);
    await generic404(get, "/console/auth/login", { password: pw }, old);
    for (const suffix of ["", "/"]) {
      const html = await get(origin + custom + suffix);
      assert.equal(html.status, 200);
      const page = await html.text();
      assert(
        page.includes('href="' + custom + '/ui.css"') &&
          page.includes('src="' + custom + '/ui.js"') &&
          page.includes('href="' + custom + '/favicon.svg"'),
      );
      assert(!page.includes("__AAG_ADMIN_PATH__"));
    }
    assert.equal((await get(origin + custom + "/ui.js")).status, 200);
    assert.equal((await get(origin + custom + "/ui.css")).status, 200);
    assert.equal((await get(origin + custom + "/logo.svg")).status, 200);
    assert.equal((await get(origin + custom + "/favicon.svg")).status, 200);
    const guest = browser(get, origin, null, custom);
    const owner = browser(get, origin, old, custom);
    assert.deepEqual(await (await guest("/auth/status")).json(), {
      configured: true,
      authenticated: false,
    });
    assert.equal((await guest("/admin/state")).status, 401);
    // __Host cookie and D1 session are deliberately not bound to the path.
    assert.equal(
      (await owner("/auth/status").then((r) => r.json())).authenticated,
      true,
    );
    assert.equal((await owner("/admin/state")).status, 200);
    assert.equal(
      (
        await owner(
          "/admin/pair-settings",
          { enabled: false },
          { "X-AAG-CSRF": "" },
        )
      ).status,
      403,
    );
    assert.equal(
      (await owner("/admin/pair-settings", { enabled: false })).status,
      200,
    );
    assert.equal((await owner("/auth/logout", {})).status, 200);
    assert.equal((await owner("/admin/state")).status, 401);
    // Device protocol origin remains independent, and unknown API routes do not disclose service state.
    assert.equal(
      (
        await guest("/api/challenge", {
          agent: "agent-a",
          device: "device-a",
          action: "login",
        })
      ).status,
      200,
    );
    await generic404(get, "/api/unknown", {});
  } finally {
    await mf.dispose();
  }
});

test("missing password or malformed reserved ADMIN_PATH never exposes public login or redirects", async () => {
  const mf = emulator(null);
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const get = mf.dispatchFetch.bind(mf);
    const root = await (await get(origin + "/")).text();
    assert.deepEqual(
      await (await get(origin + "/console/auth/status")).json(),
      { configured: false, authenticated: false },
    );
    await generic404(get, "/auth/status");
    // Reconfigure on same fixture. None of these inputs may enable a hidden
    // alternate path, collapse to /, or fall back to the default console.
    for (const invalid of [
      "",
      "/",
      "/api",
      "/AUTH",
      "/admin",
      "/ui",
      "/nested/path",
      "//example.org",
      "/x?y",
      "/x#y",
      "/trailing/",
      "/%63onsole",
      " /console",
      "/console\n",
      "<script>",
    ]) {
      await mf.setOptions(options(token(), setting(invalid)));
      assert.equal(await (await get(origin + "/")).text(), root);
      await generic404(get, "/console");
      await generic404(get, "/console/auth/status");
      await generic404(get, "/console/logo.svg");
      await generic404(get, "/console/favicon.svg");
      await generic404(get, "/console/auth/login", { password: token() });
    }
  } finally {
    await mf.dispose();
  }
});
