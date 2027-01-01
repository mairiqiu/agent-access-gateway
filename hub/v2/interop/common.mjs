import { readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
export function statePath(args) {
  if (
    args[0] !== "--state" ||
    !path.isAbsolute(args[1] || "") ||
    args[1].includes("\0")
  )
    throw Error("use --state ABSOLUTE_FRESH_FIXTURE_DIR");
  return path.resolve(args[1]);
}
export function tlsReq(origin, ca, method, route, data, headers = {}) {
  const u = new URL(origin);
  if (
    u.origin !== origin ||
    u.protocol !== "https:" ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    !route.startsWith("/") ||
    route.startsWith("//") ||
    route.includes("\\")
  )
    throw Error("fixture requests require fixed loopback TLS origin");
  return new Promise((resolve, reject) => {
    const r = https.request(
      {
        hostname: "127.0.0.1",
        port: Number(u.port),
        path: route,
        method,
        ca,
        rejectUnauthorized: true,
        headers: {
          ...headers,
          ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        },
      },
      (res) => {
        const b = [];
        let n = 0;
        res.on("data", (c) => {
          n += c.length;
          if (n > 1048576) {
            res.destroy();
            reject(Error("fixture response too large"));
          } else b.push(c);
        });
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode,
              body: JSON.parse(Buffer.concat(b)),
              headers: res.headers,
            });
          } catch (e) {
            reject(e);
          }
        });
        res.on("error", reject);
      },
    );
    r.setTimeout(10000, () => r.destroy(Error("fixture timeout")));
    r.on("error", reject);
    r.end(data === undefined ? undefined : JSON.stringify(data));
  });
}
export function readJSON(dir, file) {
  return JSON.parse(readFileSync(path.join(dir, file), "utf8"));
}
