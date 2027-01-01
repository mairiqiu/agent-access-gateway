import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
export function emulator(owner, challenge) {
  const modules = Object.fromEntries(
    ["index.js", "ui.mjs"].map((n) => [
      "worker/" + n,
      { type: "esm", contents: readFileSync("worker/" + n, "utf8") },
    ]),
  );
  return new Miniflare({
    host: "127.0.0.1",
    port: 0,
    telemetry: { enabled: false },
    enableDevRegistry: false,
    workers: [
      {
        config: {
          name: "aag",
          compatibilityDate: "2025-11-01",
          manifest: {
            mainModule: "worker/index.js",
            modulesRoot: process.cwd(),
            modules,
          },
          env: {
            DB: { type: "d1", id: "DB" },
            OWNER_TOKEN: { type: "text", value: owner },
            CHALLENGE_KEY: { type: "text", value: challenge },
          },
        },
      },
    ],
  });
}
