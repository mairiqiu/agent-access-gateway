import { shell, page, shellCSP, gameCSP } from "./game.generated.mjs";

// The two public routes serve only immutable build output; this function has
// no request headers, bindings, database, auth, or networking capabilities.
export function publicGame(path, method) {
  if (method !== "GET" && method !== "HEAD") return null;
  if (path !== "/" && path !== "/.arcade/neon") return null;
  const child = path !== "/";
  return new Response(method === "HEAD" ? null : child ? page : shell, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": child ? gameCSP : shellCSP,
      "X-Frame-Options": child ? "SAMEORIGIN" : "DENY",
      "Permissions-Policy":
        "autoplay=(), camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=(), clipboard-read=(), clipboard-write=()",
    },
  });
}
