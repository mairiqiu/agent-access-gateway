// TEST ONLY: real candidate Worker and D1 behind a disposable loopback TLS listener.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Miniflare } from "miniflare";
import { statePath, tlsReq } from "./common.mjs";
const args = process.argv.slice(2);
if (args.length !== 2) throw Error("use --state ABSOLUTE_FRESH_FIXTURE_DIR");
const dir = statePath(args);
process.umask(0o077);
fs.mkdirSync(dir, { mode: 0o700, recursive: false });
const file = (n) => path.join(dir, n);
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
    file("test-tls.key"),
    "-out",
    file("ca.pem"),
    "-subj",
    "/CN=AAG test loopback only",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  ],
  { stdio: "ignore", timeout: 30000 },
);
const ca = fs.readFileSync(file("ca.pem")),
  access = generateKeyPairSync("ed25519"),
  hub_public_key = Buffer.from(
    access.publicKey.export({ format: "jwk" }).x,
    "base64url",
  ).toString("base64"),
  pw = randomBytes(32).toString("base64url");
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
const mf = new Miniflare({
  host: "127.0.0.1",
  port: 0,
  telemetry: { enabled: false },
  enableDevRegistry: false,
  workers: [
    {
      dev: {
        outboundService: {
          type: "fetcher",
          handler: () => new Response(null, { status: 503 }),
        },
      },
      config: {
        name: "aag-v2-local-interop-only",
        compatibilityDate: "2025-11-01",
        manifest: {
          mainModule: files[0],
          modulesRoot: process.cwd(),
          modules: Object.fromEntries(
            files.map((n) => [
              n,
              { type: "esm", contents: fs.readFileSync(n, "utf8") },
            ]),
          ),
        },
        env: {
          DB: { type: "d1", id: "disposable-only" },
          ADMIN_PASSWORD: { type: "text", value: pw },
          AAG_HUB_SIGNING_KEY: {
            type: "text",
            value: access.privateKey
              .export({ format: "der", type: "pkcs8" })
              .toString("base64"),
          },
        },
      },
    },
  ],
});
let server, origin;
const write = (n, v) =>
  fs.writeFileSync(file(n), JSON.stringify(v), { mode: 0o600, flag: "wx" });
const stop = async () => {
  if (server) server.closeAllConnections();
  if (server?.listening) await new Promise((r) => server.close(r));
  await mf.dispose();
};
try {
  const db = await mf.getD1Database("DB"),
    ddl = fs
      .readFileSync("hub/v2/schema.sql", "utf8")
      .replace(/^--.*$/gm, "")
      .trim()
      .split(/;\n(?=(?:CREATE|PRAGMA|INSERT) )/)
      .filter(Boolean);
  await db.batch(ddl.map((s) => db.prepare(s)));
  server = https.createServer(
    {
      key: fs.readFileSync(file("test-tls.key")),
      cert: ca,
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
        const pieces = [];
        let n = 0;
        for await (const c of req) {
          if ((n += c.length) > 24576) {
            res.writeHead(413).end();
            return;
          }
          pieces.push(c);
        }
        const headers = {};
        for (const h of ["cookie", "origin", "x-aag-csrf", "content-type"])
          if (typeof req.headers[h] === "string") headers[h] = req.headers[h];
        headers["cf-connecting-ip"] = "127.0.0.1";
        const r = await mf.dispatchFetch(origin + req.url, {
          method: req.method,
          headers,
          ...(n ? { body: Buffer.concat(pieces) } : {}),
        });
        res.writeHead(r.status, Object.fromEntries(r.headers));
        res.end(Buffer.from(await r.arrayBuffer()));
      } catch {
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
  const login = await tlsReq(
    origin,
    ca,
    "POST",
    "/console/auth/login",
    { password: pw },
    { Origin: origin },
  );
  if (login.status !== 200) throw Error("fixture owner login failed");
  const record = {
    cookie: login.headers["set-cookie"][0].split(";")[0],
    csrf: login.body.csrf,
  };
  const pair = await tlsReq(
    origin,
    ca,
    "POST",
    "/api/v2/admin/pairing",
    { generate: true },
    { Origin: origin, Cookie: record.cookie, "X-AAG-CSRF": record.csrf },
  );
  if (pair.status !== 200) throw Error("fixture matching setup failed");
  write("owner.json", record);
  write("ready.tmp", {
    origin,
    pairing_code: pair.body.matching_code,
    hub_public_key,
    ca_file: file("ca.pem"),
  });
  fs.renameSync(file("ready.tmp"), file("ready.json"));
  console.log(
    "AAG Hub test endpoint ready (loopback TLS only). Fixture directory:",
    dir,
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      stop().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
} catch (e) {
  await stop();
  throw e;
}
