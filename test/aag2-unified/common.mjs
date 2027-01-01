// Shared guards for disposable loopback acceptance only.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { createHash } from "node:crypto";

export const FIXTURE = "aag2-unified-local-browser-fixture-1";
export function statePath(args) {
  if (
    args[0] !== "--state" ||
    !path.isAbsolute(args[1] || "") ||
    args[1].includes("\0") ||
    path.resolve(args[1]) === "/"
  )
    throw Error("use --state ABSOLUTE_FRESH_PRIVATE_FIXTURE_DIR");
  return path.resolve(args[1]);
}
export function privateDirectory(dir) {
  const stat = fs.lstatSync(dir);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(dir) !== dir ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0
  )
    throw Error("fixture directory must be private, owned, and not a symlink");
  return dir;
}
export function privateBytes(file, max = 65536) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0 ||
      stat.size <= 0 ||
      stat.size > max
    )
      throw Error("invalid private fixture file");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function privateJson(dir, file) {
  privateDirectory(dir);
  return JSON.parse(privateBytes(path.join(dir, file), 32768).toString("utf8"));
}
export function validOrigin(origin) {
  const u = new URL(origin);
  if (
    u.origin !== origin ||
    u.protocol !== "https:" ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.username ||
    u.password
  )
    throw Error("fixture origin must be exact loopback TLS");
  return u;
}
export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
export function tlsRequest(
  origin,
  ca,
  method,
  route,
  data,
  headers = {},
  json = true,
) {
  const u = validOrigin(origin);
  if (
    !["GET", "POST", "DELETE", "HEAD"].includes(method) ||
    !route.startsWith("/") ||
    route.startsWith("//") ||
    route.includes("\\") ||
    /[\r\n]/.test(route)
  )
    throw Error("invalid fixture route");
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: u.hostname,
        port: Number(u.port),
        method,
        path: route,
        ca,
        rejectUnauthorized: true,
        headers: {
          ...headers,
          ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        },
      },
      (res) => {
        let length = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          length += chunk.length;
          if (length > 2 * 1024 * 1024) {
            res.destroy();
            reject(Error("fixture response exceeded limit"));
          } else chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            const bytes = Buffer.concat(chunks);
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: json ? JSON.parse(bytes.toString("utf8")) : bytes,
            });
          } catch (e) {
            reject(e);
          }
        });
        res.on("error", reject);
      },
    );
    req.setTimeout(10000, () => req.destroy(Error("fixture HTTPS timeout")));
    req.on("error", reject);
    req.end(data === undefined ? undefined : JSON.stringify(data));
  });
}
