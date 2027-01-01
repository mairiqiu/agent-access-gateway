import { readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
export function options(password, extra = {}, outbound) {
  const modules = Object.fromEntries(
    [
      "index.js",
      "ui.mjs",
      "game.mjs",
      "game.generated.mjs",
      "ui.generated.mjs",
      "auth.mjs",
      "pairing.mjs",
      "limits.mjs",
      "retention.mjs",
      "notifications.mjs",
    ].map((n) => [
      "worker/" + n,
      { type: "esm", contents: readFileSync("worker/" + n, "utf8") },
    ]),
  );
  return {
    host: "127.0.0.1",
    port: 0,
    telemetry: { enabled: false },
    enableDevRegistry: false,
    workers: [
      {
        ...(outbound
          ? { dev: { outboundService: { type: "fetcher", handler: outbound } } }
          : {}),
        config: {
          name: "aag",
          compatibilityDate: "2025-11-01",
          manifest: {
            mainModule: "worker/index.js",
            modulesRoot: process.cwd(),
            modules,
          },
          env: {
            DB: { type: "d1", id: "DB" },
            ...(password == null
              ? {}
              : { ADMIN_PASSWORD: { type: "text", value: password } }),
            ...extra,
          },
        },
      },
    ],
  };
}
export function emulator(password, extra, outbound) {
  return new Miniflare(options(password, extra, outbound));
}

// All migrations use one statement per top-level entry. CREATE TRIGGER bodies
// contain ';', so don't split arbitrary semicolons (D1 prepares full triggers).
export async function migrate(db) {
  for (const name of (await readdir("migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    const sql = await readFile("migrations/" + name, "utf8");
    const ddl = sql
      .replace(/^\s*--[^\n]*(?:\n|$)/gm, "")
      .trim()
      .split(/;\s*\n(?=(?:CREATE|PRAGMA|ALTER|INSERT|UPDATE|DROP) )/i)
      .filter(Boolean);
    for (const statement of ddl) await db.prepare(statement).run();
  }
}

export const defaultConsole = "/console";
export function browser(
  fetcher,
  origin,
  session = null,
  consolePath = defaultConsole,
) {
  return async (route, body, headers = {}) =>
    fetcher(
      origin +
        (/^\/(?:auth|admin)\//.test(route) ? consolePath + route : route),
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined
            ? {}
            : { "Content-Type": "application/json", Origin: origin }),
          ...(session
            ? { Cookie: session.cookie, "X-AAG-CSRF": session.csrf }
            : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
}

export async function sessionFrom(response, status) {
  assert.equal(response.status, status);
  const out = await response.json();
  const raw = response.headers.get("Set-Cookie");
  assert(raw, "owner cookie missing");
  const cookie = raw.split(";")[0];
  assert.match(cookie, /^__Host-aag=[A-Za-z0-9_-]{43}$/);
  for (const expected of [
    "Secure",
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    "Max-Age=43200",
  ]) {
    assert(
      raw
        .split(";")
        .slice(1)
        .map((s) => s.trim())
        .includes(expected),
      "missing Set-Cookie attribute " + expected,
    );
  }
  assert(!/;\s*Domain=/i.test(raw), "cookie must be host-only");
  assert.equal(out.ok, true);
  assert.match(out.csrf, /^[A-Za-z0-9_-]{43}$/);
  return { cookie, csrf: out.csrf };
}

export async function loginOwner(
  fetcher,
  origin,
  password,
  consolePath = defaultConsole,
) {
  return sessionFrom(
    await browser(
      fetcher,
      origin,
      null,
      consolePath,
    )("/auth/login", { password }),
    200,
  );
}
