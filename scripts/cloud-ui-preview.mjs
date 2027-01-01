// This entry point is reachable only by the one-file preview request on
// feature/ui-preview. No production database ID or application secret is read.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const uuidRE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nameRE = /^agent-access-gateway-preview-[0-9]{1,16}-[0-9]{1,5}$/;
export function previewName(env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/feature/ui-preview" ||
    env.AAG_PREVIEW_GATE !== "true" ||
    !/^[0-9]{1,16}$/.test(env.GITHUB_RUN_ID || "") ||
    !/^[0-9]{1,5}$/.test(env.GITHUB_RUN_ATTEMPT || "")
  )
    throw Error("not an authorized isolated preview run");
  return (
    "agent-access-gateway-preview-" +
    env.GITHUB_RUN_ID +
    "-" +
    env.GITHUB_RUN_ATTEMPT
  );
}
export function dedicatedConfig(base, name, databaseId) {
  if (
    !nameRE.test(name) ||
    !uuidRE.test(databaseId) ||
    databaseId === "00000000-0000-4000-8000-000000000000" ||
    base.name !== "agent-access-gateway" ||
    base.d1_databases?.length !== 1 ||
    base.d1_databases[0].binding !== "DB" ||
    base.d1_databases[0].database_name !== "agent-access-gateway"
  )
    throw Error("unrecognized preview base config");
  // Construct rather than copying arbitrary triggers/domains/bindings/secrets.
  return {
    name,
    main: base.main,
    compatibility_date: base.compatibility_date,
    compatibility_flags: ["global_fetch_strictly_public"],
    workers_dev: true,
    d1_databases: [
      {
        binding: "DB",
        database_name: name,
        database_id: databaseId,
        migrations_dir: "migrations",
      },
    ],
  };
}
export function previewOrigin(output, name) {
  if (!nameRE.test(name)) throw Error("invalid disposable name");
  const re = new RegExp(
    "https://" + name + "\\.[a-z0-9-]+\\.workers\\.dev(?=[/\\s]|$)",
    "g",
  );
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const unique = [...new Set(clean.match(re) || [])];
  if (unique.length !== 1)
    throw Error("could not establish the exact preview origin");
  return unique[0];
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Storage API success is not a data-plane readiness signal: a new workers.dev
// hostname may still serve its initial 404. Probe only the exact disposable
// origin with no cookies/credentials before launching the browser checks.
export async function waitForPreview(origin, name, get = fetch, sleep = delay) {
  if (previewOrigin(origin, name) !== origin)
    throw Error("invalid readiness target");
  let status = "network";
  for (let attempt = 0; attempt < 26; attempt++) {
    try {
      const r = await get(origin + "/console/auth/status", {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      status = String(r.status);
      if (r.ok && r.headers.get("content-type")?.includes("application/json")) {
        const result = await r.json();
        if (result.configured === true && result.authenticated === false)
          return;
      } else {
        await r.body?.cancel();
      }
    } catch {
      status = "network";
    }
    if (attempt < 25) await sleep(3000);
  }
  throw Error(
    "dedicated HTTPS preview did not become ready (last status: " +
      status +
      ")",
  );
}
async function boundedAbsent(check, label) {
  for (let i = 0; i < 6; i++) {
    if (!(await check())) {
      console.log(label + " confirmed absent");
      return;
    }
    await delay(2000);
  }
  throw Error(label + " deletion not yet verified");
}
function client(env) {
  if (
    !/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID || "") ||
    !env.CLOUDFLARE_API_TOKEN
  )
    throw Error("Cloudflare preview credentials missing");
  const root =
    "https://api.cloudflare.com/client/v4/accounts/" +
    env.CLOUDFLARE_ACCOUNT_ID;
  return async (method, path, body) => {
    const r = await fetch(root + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (r.status === 204 && method === "DELETE") return null;
    if (r.status === 404 && (method === "GET" || method === "DELETE"))
      return null;
    const j = await r.json().catch(() => null);
    if (!r.ok || j?.success !== true)
      throw Error(
        "Cloudflare isolated-preview API " +
          method +
          " returned HTTP " +
          r.status +
          " (code " +
          (j?.errors?.[0]?.code ?? "unknown") +
          ")",
      );
    return j.result;
  };
}
function validateState(state, name) {
  if (
    state.name !== name ||
    !nameRE.test(name) ||
    typeof state.databaseMayExist !== "boolean" ||
    typeof state.workerMayExist !== "boolean" ||
    (state.databaseId != null && !uuidRE.test(state.databaseId)) ||
    (state.origin != null && previewOrigin(state.origin, name) !== state.origin)
  )
    throw Error("invalid preview cleanup state");
  return state;
}
function createController(env) {
  const name = previewName(env);
  if (!isAbsolute(env.RUNNER_TEMP || ""))
    throw Error("invalid runner temp path");
  const statePath = join(env.RUNNER_TEMP, name + ".state.json");
  const api = client(env);
  const load = () =>
    existsSync(statePath)
      ? validateState(JSON.parse(readFileSync(statePath, "utf8")), name)
      : null;
  const save = (s) =>
    writeFileSync(statePath, JSON.stringify(validateState(s, name)), {
      mode: 0o600,
    });
  async function worker() {
    const x = await api("GET", "/workers/workers/" + name);
    if (x && x.name !== name) throw Error("preview Worker name mismatch");
    if (x) return x;
    // Older script lookup may remain authoritative on some accounts. The
    // fallback still addresses only the exact unique, authorized name.
    const legacy = await api("GET", "/workers/scripts/" + name + "/settings");
    return legacy ? { name, id: name, legacy: true } : null;
  }
  async function databaseByName() {
    const xs = await api(
      "GET",
      "/d1/database?name=" + encodeURIComponent(name),
    );
    if (!Array.isArray(xs))
      throw Error("could not verify preview database list");
    const matched = xs.filter((x) => x.name === name);
    if (matched.length > 1 || matched.some((x) => !uuidRE.test(x.uuid)))
      throw Error("ambiguous preview database");
    return matched[0] || null;
  }
  async function databaseById(id) {
    if (!uuidRE.test(id || "")) throw Error("invalid preview database ID");
    const d = await api("GET", "/d1/database/" + id);
    if (d && (d.name !== name || d.uuid?.toLowerCase() !== id.toLowerCase()))
      throw Error("preview D1 target mismatch");
    return d;
  }
  async function cleanup() {
    let s = load();
    if (!s) {
      console.log("No disposable resources remain recorded for this run.");
      return;
    }
    // Never delete my account's other workers/databases: only exact run-scoped name
    // after preflight established absence and this run began creating it.
    if (s.workerMayExist) {
      const w = await worker();
      if (w) {
        if (typeof w.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(w.id))
          throw Error("invalid preview Worker ID");
        try {
          await api(
            "DELETE",
            (w.legacy ? "/workers/scripts/" : "/workers/workers/") + w.id,
          );
          await boundedAbsent(worker, "Preview Worker");
        } catch (e) {
          // If deletion fails, try closing access by deleting only this preview
          // password. Keep state so the always() step attempts deletion again.
          if (await worker()) {
            await api(
              "DELETE",
              "/workers/scripts/" + name + "/secrets/ADMIN_PASSWORD",
            ).catch(() => {});
            if (s.origin) {
              try {
                const r = await fetch(s.origin + "/console/auth/status", {
                  redirect: "error",
                  signal: AbortSignal.timeout(15000),
                });
                if (r.ok && (await r.json()).configured === false)
                  console.log(
                    "Preview password removed; management is locked while cleanup retries.",
                  );
              } catch {}
            }
          }
          throw Error(
            "Preview Worker deletion could not be verified; cleanup will retry.",
          );
        }
      } else console.log("Preview Worker confirmed absent");
      s.workerMayExist = false;
      save(s);
    }
    if (s.databaseMayExist) {
      const d = s.databaseId
        ? await databaseById(s.databaseId)
        : await databaseByName();
      if (d) {
        await api("DELETE", "/d1/database/" + d.uuid);
        await boundedAbsent(() => databaseById(d.uuid), "Preview D1");
      } else console.log("Preview D1 confirmed absent");
      s.databaseMayExist = false;
      save(s);
    }
    rmSync(statePath, { force: true });
    console.log(
      "Disposable preview cleanup verified. No production resource was targeted.",
    );
  }
  async function run() {
    if (load()) throw Error("recorded preview exists; cleanup before retry");
    if ((await worker()) || (await databaseByName()))
      throw Error("run-scoped preview already exists; refusing reuse");
    let s = {
      name,
      databaseId: null,
      databaseMayExist: false,
      workerMayExist: false,
    };
    save(s);
    const secret = randomBytes(32).toString("base64url");
    console.log("::add-mask::" + secret);
    const tmp = mkdtempSync(
      join(tmpdir(), "aag-preview-" + env.GITHUB_RUN_ID + "-"),
    );
    const config = resolve(
      ".preview-wrangler-" +
        env.GITHUB_RUN_ID +
        "-" +
        env.GITHUB_RUN_ATTEMPT +
        ".json",
    );
    const secretFile = join(tmp, "worker-secrets.json"),
      pwdFile = join(tmp, "browser-password");
    let errors = [];
    let configWritten = false;
    const redact = (v) =>
      String(v || "")
        .replaceAll(secret, "[masked]")
        .replaceAll(env.CLOUDFLARE_API_TOKEN, "[masked]")
        .replaceAll(env.CLOUDFLARE_ACCOUNT_ID, "[masked]")
        .replaceAll(s.databaseId || "__never_match__", "[masked]");
    try {
      s.databaseMayExist = true;
      save(s);
      const created = await api("POST", "/d1/database", { name });
      if (created?.name !== name || !uuidRE.test(created?.uuid || ""))
        throw Error("Cloudflare returned an unexpected preview D1");
      s.databaseId = created.uuid;
      save(s);
      console.log("::add-mask::" + created.uuid);
      if (!(await databaseById(created.uuid)))
        throw Error("new isolated D1 not found");
      const base = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
      writeFileSync(
        config,
        JSON.stringify(dedicatedConfig(base, name, created.uuid)),
        { mode: 0o600, flag: "wx" },
      );
      configWritten = true;
      writeFileSync(secretFile, JSON.stringify({ ADMIN_PASSWORD: secret }), {
        mode: 0o600,
        flag: "wx",
      });
      writeFileSync(pwdFile, secret, { mode: 0o600, flag: "wx" });
      const wrangler = resolve("node_modules/.bin/wrangler");
      function command(args) {
        try {
          return execFileSync(wrangler, args, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 180000,
            maxBuffer: 8 * 1024 * 1024,
          });
        } catch (err) {
          throw Error(
            "preview Wrangler failed: " +
              redact(err.stderr || err.stdout || err.message).slice(-3000),
          );
        }
      }
      command([
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
        "--config",
        config,
      ]);
      console.log("Dedicated preview migrations applied.");
      s.workerMayExist = true;
      save(s);
      const output = command([
        "deploy",
        "--config",
        config,
        "--secrets-file",
        secretFile,
      ]);
      if (!(await worker())) throw Error("new isolated Worker not found");
      // Check the deployed binding before any browser action.
      const settings = await api(
        "GET",
        "/workers/scripts/" + name + "/settings",
      );
      const bound =
        settings?.bindings?.filter((b) => b.name === "DB" && b.type === "d1") ||
        [];
      if (
        bound.length !== 1 ||
        (bound[0].id ?? bound[0].database_id)?.toLowerCase() !==
          created.uuid.toLowerCase()
      )
        throw Error("deployed preview D1 binding mismatch");
      const origin = previewOrigin(output, name);
      s.origin = origin;
      save(s);
      console.log("Isolated HTTPS Worker deployed: " + origin);
      await waitForPreview(origin, name);
      const browserEnv = {
        ...env,
        AAG_PREVIEW_ORIGIN: origin,
        AAG_PREVIEW_PASSWORD_FILE: pwdFile,
        AAG_E2E_BIN: resolve("bin/aag-fixture"),
      };
      // Browser and Go fixture receive neither deployment credentials nor any
      // production database identifier.
      for (const k of Object.keys(browserEnv))
        if (
          k.startsWith("CLOUDFLARE_") ||
          k === "AAG_SCREENSHOTS" ||
          k === "AAG_GAME_CAPTURES"
        )
          delete browserEnv[k];
      try {
        const result = execFileSync(
          process.execPath,
          ["--test", "test/browser-ui.e2e.mjs", "test/public-game.e2e.mjs"],
          {
            env: browserEnv,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 240000,
            maxBuffer: 8 * 1024 * 1024,
          },
        );
        console.log(redact(result));
      } catch (err) {
        throw Error(
          "deployed preview acceptance failed: " +
            redact((err.stdout || "") + "\n" + (err.stderr || "")).slice(-5000),
        );
      }
    } catch (e) {
      errors.push(redact(e.message));
    } finally {
      try {
        await cleanup();
      } catch (e) {
        errors.push(redact(e.message));
      }
      if (configWritten) rmSync(config, { force: true });
      rmSync(tmp, { force: true, recursive: true });
    }
    if (errors.length) throw Error(errors.join("\n"));
  }
  return { run, cleanup };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const mode = process.argv[2];
  if (mode !== "run" && mode !== "cleanup")
    throw Error("expected run or cleanup");
  const controller = createController(process.env);
  await controller[mode]();
}
