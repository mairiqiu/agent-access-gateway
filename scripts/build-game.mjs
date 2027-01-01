// Produce an entirely self-contained game document and pin its executable bytes
// in CSP. This script is also the packaging allowlist: no third-party requests
// or runtime loaders needed, and no upstream promotional assets are bundled.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const source = new URL("../game/neon-swarm/", import.meta.url);
const read = (file) => readFile(new URL(file, source), "utf8");
const [template, code, css, license] = await Promise.all(
  ["index.html", "game.js", "style.css", "LICENSE"].map(read),
);
const script = "/*!\n" + license.trimEnd() + "\n*/\n" + code;
const hash = (value) =>
  "'sha256-" + createHash("sha256").update(value).digest("base64") + "'";
if (/<\/script/i.test(script) || /<\/style/i.test(css))
  throw Error("unexpected raw-text terminator");
const inline = (markup, placeholder, replacement) => {
  if (markup.split(placeholder).length !== 2)
    throw Error("game template changed");
  return markup.replace(placeholder, () => replacement);
};
let page = inline(
  template,
  '<link rel="stylesheet" href="style.css">',
  "<style>" + css + "</style>",
);
page = inline(
  page,
  '<script src="game.js"></script>',
  "<script>" + script + "</script>",
);
const shellStyle =
  "html,body{height:100%;margin:0;background:#060612;color:#e2e8f0}iframe{display:block;width:100%;height:100%;border:0}";
const shell =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Neon Swarm</title><style>' +
  shellStyle +
  '</style></head><body><iframe title="Neon Swarm" sandbox="allow-scripts" referrerpolicy="no-referrer" credentialless src="/.arcade/neon"></iframe></body></html>';
const common =
  "default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'none'; worker-src 'none'; style-src-attr 'none'; script-src-attr 'none'";
const shellCSP =
  common +
  "; script-src 'none'; style-src " +
  hash(shellStyle) +
  "; frame-src 'self'; frame-ancestors 'none'";
const gameCSP =
  common +
  "; sandbox allow-scripts; script-src " +
  hash(script) +
  "; style-src " +
  hash(css) +
  "; frame-src 'none'; frame-ancestors 'self'";
await writeFile(
  new URL("../worker/game.generated.mjs", import.meta.url),
  Object.entries({ shell, page, shellCSP, gameCSP })
    .map(([k, v]) => "export const " + k + " = " + JSON.stringify(v) + ";\n")
    .join(""),
);
