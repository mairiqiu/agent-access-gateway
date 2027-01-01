import "./build-game.mjs";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = resolve(root, ".ui-build");

// Naive UI's locked css-render creates dynamic <style> elements. Attach
// the per-document nonce at their creation point, rather than relaxing CSP.
// Fail a build if a dependency upgrade changes this specific helper.
let noncePatched = 0;
const cssRenderNonce = {
  name: "aag-css-render-csp-nonce",
  enforce: "pre",
  transform(code, id) {
    if (!/[/\\]css-render[/\\](?:esm|lib)[/\\]utils\.js$/.test(id)) return;
    const needle = "const el = document.createElement('style');";
    if (code.split(needle).length !== 2)
      throw Error(
        "Unexpected css-render style creation helper; review CSP integration.",
      );
    noncePatched++;
    return code.replace(
      needle,
      needle +
        `
      const cspNonce = document.querySelector('meta[name="aag-style-nonce"]')?.content;
      if (!cspNonce) throw new Error("Missing document style nonce");
      el.nonce = cspNonce;
    `,
    );
  },
};
await build({
  configFile: false,
  root: resolve(root, "web"),
  plugins: [cssRenderNonce, vue()],
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  build: {
    outDir: out,
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    license: { fileName: "third-party-licenses.md" },
    lib: {
      entry: resolve(root, "web/main.js"),
      name: "AgentAccessGatewayUI",
      formats: ["iife"],
      fileName: () => "ui.js",
      cssFileName: "ui",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
if (noncePatched !== 1)
  throw Error(
    "Expected one known css-render CSP integration, found " + noncePatched,
  );
let home = await readFile(resolve(root, "web/index.html"), "utf8");
const bundled = await readFile(resolve(out, "ui.js"), "utf8");
if (bundled.includes("process.env.NODE_ENV"))
  throw Error("non-browser build environment reference");
const licenses = await readFile(
  resolve(out, "third-party-licenses.md"),
  "utf8",
);
// The pinned official Soybean Admin source is vendored rather than installed
// as an npm package; retain its MIT notice in distributed JS assets too.
const soybeanLicense = await readFile(
  resolve(root, "web/vendor/soybean-layout/LICENSE"),
  "utf8",
);
const ui =
  "/*!\n" +
  (
    licenses +
    "\n\nSoybean Admin v2.3.1 — vendored modules\n" +
    soybeanLicense
  ).replaceAll("*/", "* /") +
  "\n*/\n" +
  bundled;
const css = await readFile(resolve(out, "ui.css"), "utf8");
const brandLogo = await readFile(
  resolve(root, "web/assets/aag-logo.svg"),
  "utf8",
);
const favicon = await readFile(
  resolve(root, "web/assets/aag-favicon.svg"),
  "utf8",
);
if (
  !home.includes('id="app"') ||
  !home.includes('href="__AAG_ADMIN_PATH__/favicon.svg"') ||
  !home.includes('href="__AAG_ADMIN_PATH__/ui.css"') ||
  !home.includes('src="__AAG_ADMIN_PATH__/ui.js"')
)
  throw Error("UI document must reference self-hosted JavaScript and CSS");
if (!home.includes("</head>") || home.includes("__AAG_STYLE_NONCE__"))
  throw Error("Expected a single build-owned nonce placeholder");
home = home.replace(
  "</head>",
  '<meta name="aag-style-nonce" content="__AAG_STYLE_NONCE__"></head>',
);
const assetBytes = Buffer.byteLength(ui) + Buffer.byteLength(css);
const compressed = gzipSync(ui).length + gzipSync(css).length;
if (compressed > 750 * 1024) throw Error("UI exceeds compressed size budget");
await writeFile(
  resolve(root, "worker/ui.generated.mjs"),
  [
    "// Generated from web/ by npm run build:ui. Do not edit or commit.",
    "export const home = " + JSON.stringify(home) + ";",
    "export const ui = " + JSON.stringify(ui) + ";",
    "export const css = " + JSON.stringify(css) + ";",
    "export const brandLogo = " + JSON.stringify(brandLogo) + ";",
    "export const favicon = " + JSON.stringify(favicon) + ";",
  ].join("\n") + "\n",
);
console.log(
  "Self-hosted Vue + Naive UI assets: " +
    Math.round(assetBytes / 1024) +
    " KiB, gzip " +
    Math.round(compressed / 1024) +
    " KiB",
);
