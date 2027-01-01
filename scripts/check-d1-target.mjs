// This is a read-only preflight. It runs on the opt-in trusted main job only.
const {
  CLOUDFLARE_ACCOUNT_ID: account,
  CLOUDFLARE_D1_DATABASE_ID: id,
  CLOUDFLARE_API_TOKEN: token,
} = process.env;
if (
  !/^[0-9a-f]{32}$/i.test(account || "") ||
  !/^[0-9a-f-]{36}$/i.test(id || "") ||
  !token
)
  throw Error("invalid deployment target");
const r = await fetch(
  "https://api.cloudflare.com/client/v4/accounts/" +
    account +
    "/d1/database/" +
    id,
  {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  },
);
if (!r.ok)
  throw Error(
    "D1 target lookup failed, HTTP " +
      r.status +
      "; no migrations have been applied",
  );
const j = await r.json();
if (
  j.success !== true ||
  j.result?.name !== "agent-access-gateway" ||
  j.result?.uuid?.toLowerCase() !== id.toLowerCase()
)
  throw Error(
    "D1 target name/UUID does not match agent-access-gateway; refusing deployment",
  );
console.log(
  "Verified the intended D1 database. No credentials or IDs displayed.",
);
