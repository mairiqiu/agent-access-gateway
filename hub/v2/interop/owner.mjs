// Disposable CI owner driver, not an owner API or installed CLI. Never sends requests outside loopback.
import fs from "node:fs";
import path from "node:path";
import { statePath, readJSON, tlsReq } from "./common.mjs";
const args = process.argv.slice(2),
  dir = statePath(args),
  [method, target, body] = args.slice(2);
if (
  !["GET", "POST", "DELETE"].includes(method) ||
  typeof target !== "string" ||
  target.length > 512 ||
  !/^[a-z0-9_/?&=-]+$/.test(target) ||
  args.length > 5
)
  throw Error(
    "usage: --state DIR GET|POST|DELETE ADMIN_SUFFIX [JSON or - for stdin]",
  );
let data =
  body === undefined
    ? method === "POST"
      ? {}
      : undefined
    : JSON.parse(body === "-" ? fs.readFileSync(0, "utf8") : body);
const ready = readJSON(dir, "ready.json"),
  owner = readJSON(dir, "owner.json"),
  ca = fs.readFileSync(path.join(dir, "ca.pem"));
const r = await tlsReq(
  ready.origin,
  ca,
  method,
  "/api/v2/admin/" + target,
  data,
  { Origin: ready.origin, Cookie: owner.cookie, "X-AAG-CSRF": owner.csrf },
);
console.log(JSON.stringify(r.body));
if (r.status < 200 || r.status > 299) process.exitCode = 1;
