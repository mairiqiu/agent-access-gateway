// Independent AAG2 candidate; never used by current main Worker build.
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
const root = fileURLToPath(new URL("../", import.meta.url));
const fixture = process.argv.includes("--fixture");
if (process.argv.slice(2).some((x) => x !== "--fixture"))
  throw Error("unexpected build option");
const out = resolve(root, fixture ? ".aag2-ui-fixture" : ".aag2-ui-build");
let patched = 0;
const nonce = {
  name: "aag2-css-render-csp-nonce",
  enforce: "pre",
  transform(code, id) {
    if (!/[/\\]css-render[/\\](?:esm|lib)[/\\]utils\.js$/.test(id)) return;
    const needle = "const el = document.createElement('style');";
    if (code.split(needle).length !== 2)
      throw Error("Review locked css-render CSP helper");
    patched++;
    return code.replace(
      needle,
      needle +
        `const cspNonce=document.querySelector('meta[name="aag-style-nonce"]')?.content;if(!cspNonce)throw new Error("Missing document style nonce");el.nonce=cspNonce;`,
    );
  },
};
await build({
  configFile: false,
  root: resolve(root, "web"),
  plugins: [nonce, vue()],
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
      entry: resolve(root, "web/aag2", fixture ? "fixture-main.ts" : "main.ts"),
      name: "AgentAccessGatewayV2",
      formats: ["iife"],
      fileName: () => "ui.js",
      cssFileName: "ui",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
if (patched !== 1) throw Error("Expected exactly one nonce integration");
const html = await readFile(resolve(root, "web/index.html"), "utf8");
await writeFile(
  resolve(out, "index.html"),
  html.replace(
    "</head>",
    '<meta name="aag-style-nonce" content="__AAG_STYLE_NONCE__"></head>',
  ),
);
const bundled = await readFile(resolve(out, "ui.js"), "utf8");
const licenses = await readFile(
  resolve(out, "third-party-licenses.md"),
  "utf8",
);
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
if (gzipSync(ui).length + gzipSync(css).length > 750 * 1024)
  throw Error("AAG2 UI exceeds compressed size budget");
await writeFile(resolve(out, "ui.js"), ui);
if (
  !fixture &&
  (ui.includes("aag2-fixture-demo-only") ||
    ui.includes("fixture-generated-example-only") ||
    ui.includes("NAS 演示机"))
)
  throw Error("Fixture leakage into real candidate!");
console.log(
  fixture
    ? "Built isolated fixture-only UI"
    : "Built real Hub-v2 candidate (not deployed)",
);
