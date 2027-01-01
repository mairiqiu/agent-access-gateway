// Build-only: the same upstream UnoCSS version and preset as the existing Soybean layout.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { presetSoybeanAdmin } from "../soybean-layout/upstream/uno-preset/index.ts";
if (!process.argv[2])
  throw Error("Provide the pinned isolated UnoCSS node_modules directory");
const modules = resolve(process.argv[2]);
const { createGenerator } = await import(
  pathToFileURL(resolve(modules, "@unocss/core/dist/index.mjs")).href
);
const { presetWind3 } = await import(
  pathToFileURL(resolve(modules, "@unocss/preset-wind3/dist/index.mjs")).href
);
const classes = [
  "card-wrapper",
  "flex-col-stretch",
  "gap-16px",
  "flex-y-center",
  "justify-between",
  "text-16px",
  "text-30px",
  "text-white",
  "px-16px",
  "pb-4px",
  "pt-8px",
  "pt-12px",
];
const uno = await createGenerator({
  presets: [presetWind3({ dark: "class" }), presetSoybeanAdmin()],
  shortcuts: { "card-wrapper": "rd-8px shadow-sm" },
});
const result = await uno.generate(new Set(classes), {
  preflights: false,
  scope: ".aag-soy-shell",
});
if (classes.some((c) => !result.matched.has(c)))
  throw Error("missing upstream resource utility");
await writeFile(
  new URL("./utilities.generated.css", import.meta.url),
  "/* Generated with pinned Soybean v2.3.1 UnoCSS preset and card-wrapper shortcut. */\n" +
    // Minimum Uno shadow defaults needed when global preflights are intentionally disabled.
    ".aag-soy-shell { --un-shadow-inset: ; --un-ring-offset-shadow: 0 0 rgb(0 0 0 / 0); --un-ring-shadow: 0 0 rgb(0 0 0 / 0); }\n" +
    result.css +
    "\n",
);
