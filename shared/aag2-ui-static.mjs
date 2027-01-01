// Cloud-neutral AAG2 UI asset responder. No auth/session/database operations and
// no static routing outside the configured management path. The caller must
// separately route API requests to the actual Hub. All assets are build-owned.
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const reserved = new Set(["/api", "/auth", "/admin", "/ui"]);
export function createAag2UiResponder({
  adminBase,
  home,
  ui,
  css,
  logo,
  favicon,
}) {
  if (
    typeof adminBase !== "string" ||
    !/^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(adminBase) ||
    reserved.has(adminBase.toLowerCase()) ||
    ![home, ui, css, logo, favicon].every(
      (x) => typeof x === "string" && x.length,
    )
  )
    throw new Error("invalid AAG2 UI configuration");
  if (
    !home.includes('id="app"') ||
    !home.includes("__AAG_ADMIN_PATH__/ui.js") ||
    !home.includes("__AAG_ADMIN_PATH__/ui.css") ||
    !home.includes("__AAG_ADMIN_PATH__/favicon.svg") ||
    home.split("__AAG_STYLE_NONCE__").length !== 2 ||
    ui.includes("aag2-fixture-demo-only") ||
    ui.includes("fixture-generated-example-only") ||
    ui.includes("NAS 演示机")
  )
    throw new Error("invalid or fixture AAG2 bundle");
  const assets = new Map([
    [adminBase + "/ui.js", [ui, "application/javascript; charset=utf-8"]],
    [adminBase + "/ui.css", [css, "text/css; charset=utf-8"]],
    [adminBase + "/logo.svg", [logo, "image/svg+xml"]],
    [adminBase + "/favicon.svg", [favicon, "image/svg+xml"]],
  ]);
  return (req) => {
    const method = req.method;
    if (method !== "GET" && method !== "HEAD") return null;
    const p = new URL(req.url).pathname;
    if (p === adminBase || p === adminBase + "/") {
      const nonce = btoa(
        String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))),
      );
      return new Response(
        method === "HEAD"
          ? null
          : home
              .replaceAll("__AAG_ADMIN_PATH__", adminBase)
              .replace("__AAG_STYLE_NONCE__", nonce),
        {
          headers: {
            ...headers,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; style-src 'self' 'nonce-" +
              nonce +
              "'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
          },
        },
      );
    }
    const asset = assets.get(p);
    if (!asset) return null;
    return new Response(method === "HEAD" ? null : asset[0], {
      headers: { ...headers, "Content-Type": asset[1] },
    });
  };
}
