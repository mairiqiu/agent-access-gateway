// TEST ONLY: one actual AAG2 UI + Hub Worker + disposable D1 + loopback TLS.
// Existing Host acceptance owner.mjs can use ready.json / owner.json unchanged.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { createAag2UiResponder } from "../../shared/aag2-ui-static.mjs";
import {
  FIXTURE,
  statePath,
  privateDirectory,
  sha256,
  tlsRequest,
} from "./common.mjs";

const args = process.argv.slice(2);
if (args.length !== 4 || args[2] !== "--hub" || !path.isAbsolute(args[3]))
  throw Error(
    "use --state ABSOLUTE_FRESH_FIXTURE_DIR --hub ABSOLUTE_LOCAL_HUB_CHECKOUT",
  );
if (typeof process.getuid !== "function" || process.getuid() === 0)
  throw Error(
    "run the fixture as the disposable runner's ordinary owner, not root",
  );
const root = fileURLToPath(new URL("../../", import.meta.url));
const hub = fs.realpathSync(args[3]);
const contract = JSON.parse(
  fs.readFileSync(path.join(hub, "hub/v2/contract.json"), "utf8"),
);
if (contract.contract !== "aag-hub/2.0-candidate.2")
  throw Error("unexpected Hub contract");
const built = path.join(root, ".aag2-ui-build");
const adminBase = "/console"; // exact original interop owner/CLI path
const raw = (n) => fs.readFileSync(path.join(built, n), "utf8");
const respondUi = createAag2UiResponder({
  adminBase,
  home: raw("index.html"),
  ui: raw("ui.js"),
  css: raw("ui.css"),
  logo: fs.readFileSync(path.join(root, "web/assets/aag-logo.svg"), "utf8"),
  favicon: fs.readFileSync(
    path.join(root, "web/assets/aag-favicon.svg"),
    "utf8",
  ),
});
const dir = statePath(args);
privateDirectory(path.dirname(dir));
process.umask(0o077);
fs.mkdirSync(dir, { mode: 0o700, recursive: false });
privateDirectory(dir);
const file = (n) => path.join(dir, n);
const openssl = (argv) =>
  execFileSync("openssl", argv, { stdio: "ignore", timeout: 30000 });
// Independent root and a signed loopback server leaf: do not use Chromium's
// ignoreHTTPSErrors, a globally trusted certificate, or a production CA.
openssl([
  "req",
  "-x509",
  "-newkey",
  "rsa:2048",
  "-sha256",
  "-nodes",
  "-days",
  "1",
  "-keyout",
  file("fixture-ca.key"),
  "-out",
  file("ca.pem"),
  "-subj",
  "/CN=AAG2 disposable fixture CA",
  "-addext",
  "basicConstraints=critical,CA:TRUE",
  "-addext",
  "keyUsage=critical,keyCertSign,cRLSign",
]);
openssl([
  "req",
  "-new",
  "-newkey",
  "rsa:2048",
  "-sha256",
  "-nodes",
  "-keyout",
  file("test-tls.key"),
  "-out",
  file("test-tls.csr"),
  "-subj",
  "/CN=127.0.0.1",
]);
fs.writeFileSync(
  file("tls-ext.cnf"),
  [
    "basicConstraints=critical,CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    "subjectAltName=IP:127.0.0.1",
  ].join("\n") + "\n",
  { mode: 0o600, flag: "wx" },
);
openssl([
  "x509",
  "-req",
  "-in",
  file("test-tls.csr"),
  "-CA",
  file("ca.pem"),
  "-CAkey",
  file("fixture-ca.key"),
  "-CAcreateserial",
  "-days",
  "1",
  "-sha256",
  "-out",
  file("test-tls.pem"),
  "-extfile",
  file("tls-ext.cnf"),
]);
openssl([
  "verify",
  "-CAfile",
  file("ca.pem"),
  "-verify_ip",
  "127.0.0.1",
  file("test-tls.pem"),
]);
const ca = fs.readFileSync(file("ca.pem"));
const access = generateKeyPairSync("ed25519");
const hub_public_key = Buffer.from(
  access.publicKey.export({ format: "jwk" }).x,
  "base64url",
).toString("base64");
const pw = randomBytes(32).toString("base64url");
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
        name: "aag2-unified-disposable-browser-only",
        compatibilityDate: "2025-11-01",
        manifest: {
          mainModule: files[0],
          modulesRoot: hub,
          modules: Object.fromEntries(
            files.map((n) => [
              n,
              {
                type: "esm",
                contents: fs.readFileSync(path.join(hub, n), "utf8"),
              },
            ]),
          ),
        },
        env: {
          DB: { type: "d1", id: "aag2-unified-fresh-only" },
          ADMIN_PATH: { type: "text", value: adminBase },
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
async function pipeResponse(r, res) {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}
try {
  const db = await mf.getD1Database("DB");
  const ddl = fs
    .readFileSync(path.join(hub, "hub/v2/schema.sql"), "utf8")
    .replace(/^--.*$/gm, "")
    .trim()
    .split(/;\n(?=(?:CREATE|PRAGMA|INSERT) )/)
    .filter(Boolean);
  await db.batch(ddl.map((s) => db.prepare(s)));
  server = https.createServer(
    {
      key: fs.readFileSync(file("test-tls.key")),
      cert: fs.readFileSync(file("test-tls.pem")),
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
        const staticAsset = respondUi({ method: req.method, url: url.href });
        if (staticAsset) {
          await pipeResponse(staticAsset, res);
          return;
        }
        // No routes outside the actual disposable Hub API, including unknown
        // paths and the neutral root, are passed on to another service.
        if (
          !p.startsWith("/api/v2/admin/") &&
          !p.startsWith("/api/v2/host/") &&
          p !== "/api/v2/pair" &&
          !p.startsWith(adminBase + "/auth/") &&
          p !== adminBase + "/admin/notifications"
        ) {
          res
            .writeHead(404, {
              "Cache-Control": "no-store",
              "Content-Type": "application/json",
            })
            .end('{"error":{"code":"not_found","message":"not_found"}}');
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 24576) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const headers = {};
        for (const h of ["cookie", "origin", "x-aag-csrf", "content-type"])
          if (typeof req.headers[h] === "string") headers[h] = req.headers[h];
        headers["cf-connecting-ip"] = "127.0.0.1";
        const r = await mf.dispatchFetch(origin + req.url, {
          method: req.method,
          headers,
          ...(size ? { body: Buffer.concat(chunks) } : {}),
        });
        await pipeResponse(r, res);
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
  const login = await tlsRequest(
    origin,
    ca,
    "POST",
    adminBase + "/auth/login",
    { password: pw },
    { Origin: origin },
  );
  if (login.status !== 200) throw Error("fixture owner CLI bootstrap failed");
  const owner = {
    cookie: login.headers["set-cookie"][0].split(";")[0],
    csrf: login.body.csrf,
  };
  const pair = await tlsRequest(
    origin,
    ca,
    "POST",
    "/api/v2/admin/pairing",
    { generate: true },
    { Origin: origin, Cookie: owner.cookie, "X-AAG-CSRF": owner.csrf },
  );
  if (pair.status !== 200) throw Error("fixture matching setup failed");
  write("owner.json", owner); // exact existing owner.mjs fixture shape
  write("browser-owner.json", {
    fixture: FIXTURE,
    origin,
    admin_base: adminBase,
    password: pw,
    ca_sha256: sha256(ca),
  });
  write("ready.tmp", {
    origin,
    pairing_code: pair.body.matching_code,
    hub_public_key,
    ca_file: file("ca.pem"),
  });
  fs.renameSync(file("ready.tmp"), file("ready.json"));
  console.log(
    "PASS unified AAG2 UI and Hub ready on verified fresh loopback TLS. No external notification delivery.",
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () =>
      stop().then(
        () => process.exit(0),
        () => process.exit(1),
      ),
    );
} catch (e) {
  await stop();
  throw e;
}
