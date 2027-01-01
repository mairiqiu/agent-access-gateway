// Build only the AAG2 UI and the existing isolated public game. Generated
// asset modules are never committed, and this script never deploys anything.
import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
if(process.argv.length!==2)throw Error("unexpected candidate build options");
await import("./build-aag2-ui.mjs");
await import("./build-game.mjs");
const names={home:".aag2-ui-build/index.html",ui:".aag2-ui-build/ui.js",css:".aag2-ui-build/ui.css",logo:"web/assets/aag-logo.svg",favicon:"web/assets/aag-favicon.svg"};
const assets=Object.fromEntries(await Promise.all(Object.entries(names).map(async([k,v])=>[k,await readFile(new URL("../"+v,import.meta.url),"utf8")])));
const module="// Generated from the real v2 UI, do not commit.\nexport default "+JSON.stringify(assets)+";\n";
if(gzipSync(module).length>800*1024)throw Error("candidate UI generated bundle exceeds budget");
await writeFile(new URL("../hub/v2/ui.generated.mjs",import.meta.url),module);
console.log("Built independent V2 application assets; generated compressed UI size:",gzipSync(module).length);
