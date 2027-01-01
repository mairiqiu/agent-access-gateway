import { readFileSync, writeFileSync } from "node:fs";
const env = process.env,
  cfg = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url)));
if (
  !/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID || "") ||
  !env.CLOUDFLARE_API_TOKEN
)
  throw Error("missing account credentials");
if (
  !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
    env.CLOUDFLARE_D1_DATABASE_ID || "",
  ) ||
  env.CLOUDFLARE_D1_DATABASE_ID === cfg.d1_databases[0].database_id
)
  throw Error("invalid D1 database ID");
if (
  [env.AAG_OWNER, env.AAG_CHALLENGE].some((s) => !s || s.length < 43) ||
  env.AAG_OWNER === env.AAG_CHALLENGE
)
  throw Error(
    "supply two independent random secrets (32 bytes each, base64url encoded)",
  );
cfg.d1_databases[0].database_id = env.CLOUDFLARE_D1_DATABASE_ID;
writeFileSync("wrangler.deploy.json", JSON.stringify(cfg, null, 2), {
  mode: 0o600,
});
