const e = new TextEncoder(),
  d = new TextDecoder("utf-8", { fatal: true });
export const bad = (s = 400, c = "invalid_request") => {
  throw Object.assign(new Error(c), { code: s, tag: c });
};
export function check(b, status = 400, c = "invalid_request") {
  if (!b) bad(status, c);
}
export function fields(x, req = [], opt = []) {
  check(
    x &&
      Object.getPrototypeOf(x) === Object.prototype &&
      req.every((k) => Object.hasOwn(x, k)) &&
      Object.keys(x).every((k) => [...req, ...opt].includes(k)),
  );
}
export const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
export const b64u = (b) =>
  b64(b).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export function fromu(s) {
  check(
    typeof s === "string" && s.length <= 22000 && /^[A-Za-z0-9_-]+$/.test(s),
  );
  let b;
  try {
    b = raw(s.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    bad();
  }
  check(b64u(b) === s);
  return b;
}
export const rand = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
export const isId = (s) =>
  typeof s === "string" && s.length === 32 && /^[a-f0-9]{32}$/.test(s);
export const isFP = (s) =>
  typeof s === "string" &&
  s.length === 50 &&
  /^SHA256:[a-zA-Z0-9+/]{43}$/.test(s);
export async function hash(s) {
  return b64u(await crypto.subtle.digest("SHA-256", e.encode(s)));
}
export async function pairMAC(key, s) {
  const k = await crypto.subtle.importKey(
    "raw",
    e.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64u(await crypto.subtle.sign("HMAC", k, e.encode("AAG2-PAIR\n" + s)));
}
export function matchCode(s) {
  return (
    typeof s === "string" &&
    s.length >= 16 &&
    s.length <= 128 &&
    s === s.trim() &&
    !/[\x00-\x1f\x7f]/.test(s)
  );
}
export function name(s) {
  return (
    typeof s === "string" &&
    s === s.trim() &&
    s.length > 0 &&
    s.length <= 64 &&
    !/[\x00-\x1f\x7f]/.test(s)
  );
}
export function pathOk(s) {
  return (
    typeof s === "string" &&
    s.length <= 1024 &&
    e.encode(JSON.stringify(s)).length <= 1026 &&
    s.startsWith("/") &&
    s !== "/" &&
    !/[\\%\x00-\x1f\x7f]/.test(s) &&
    s
      .slice(1)
      .split("/")
      .every((x) => x && x !== "." && x !== "..")
  );
}
export function keyBytes(s) {
  check(
    typeof s === "string" && s.length === 44 && /^[A-Za-z0-9+/]{43}=$/.test(s),
  );
  const b = raw(s);
  check(b.length === 32 && b64(b) === s);
  return b;
}
export async function fingerprint(b) {
  return (
    "SHA256:" + b64(await crypto.subtle.digest("SHA-256", b)).replace(/=+$/, "")
  );
}
export async function sshFP(s) {
  check(typeof s === "string" && s.length < 512);
  const m = /^ssh-ed25519 ([A-Za-z0-9+/=]+)(?: [^\x00-\x1f\x7f]+)?$/.exec(s);
  check(m);
  let b;
  try {
    b = raw(m[1]);
  } catch {
    bad();
  }
  check(
    b64(b) === m[1] &&
      b.length === 51 &&
      new DataView(b.buffer).getUint32(0) === 11 &&
      d.decode(b.slice(4, 15)) === "ssh-ed25519" &&
      new DataView(b.buffer).getUint32(15) === 32,
  );
  return fingerprint(b);
}
export function unpack(x) {
  fields(x, ["payload", "signature"]);
  let p;
  try {
    p = JSON.parse(d.decode(fromu(x.payload)));
  } catch {
    bad();
  }
  check(p && Object.getPrototypeOf(p) === Object.prototype);
  return p;
}
export async function verifyHost(pub, path, x) {
  const k = await crypto.subtle.importKey(
    "raw",
    keyBytes(pub),
    "Ed25519",
    false,
    ["verify"],
  );
  const sig = fromu(x.signature);
  check(
    sig.length === 64 &&
      (await crypto.subtle.verify(
        "Ed25519",
        k,
        sig,
        e.encode("AAG2-HOST\n" + path + "\n" + x.payload),
      )),
    403,
    "denied",
  );
}
export async function issuer(pkcs8) {
  try {
    const key = await crypto.subtle.importKey(
        "pkcs8",
        raw(pkcs8),
        "Ed25519",
        true,
        ["sign"],
      ),
      pub = await crypto.subtle.exportKey("jwk", key);
    return {
      pub: b64(fromu(pub.x)),
      sign: async (path, b) => {
        const payload = b64u(e.encode(JSON.stringify(b)));
        return {
          payload,
          signature: b64u(
            await crypto.subtle.sign(
              "Ed25519",
              key,
              e.encode("AAG2-HUB\n" + path + "\n" + payload),
            ),
          ),
        };
      },
    };
  } catch {
    bad(503, "issuer_unavailable");
  }
}
