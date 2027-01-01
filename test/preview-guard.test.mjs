import { test } from "node:test";
import assert from "node:assert/strict";
import { previewGate, requestPath } from "../scripts/preview-gate.mjs";
import {
  previewName,
  dedicatedConfig,
  previewOrigin,
  waitForPreview,
} from "../scripts/cloud-ui-preview.mjs";
const before = "a".repeat(40),
  after = "b".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF: "refs/heads/feature/ui-preview",
  AAG_PREVIEW_GATE: "true",
  GITHUB_RUN_ID: "12345",
  GITHUB_RUN_ATTEMPT: "1",
  BEFORE_SHA: before,
  GITHUB_SHA: after,
};
const name = "agent-access-gateway-preview-12345-1";
const id = "12345678-90ab-4567-8123-0123456789ab";
const fakeGit = (...args) => {
  if (args[0] === "rev-parse") return after;
  if (args[0] === "diff") return requestPath + "\0";
  if (args[1] === "-s") return before;
  return '{"purpose":"isolated-ui-acceptance"}';
};
test("preview is only explicitly requested on the dedicated branch", () => {
  assert(previewGate(env, fakeGit));
  assert.equal(previewName(env), name);
  for (const ref of [
    "refs/heads/main",
    "refs/pull/1/merge",
    "refs/heads/other",
  ]) {
    assert.equal(previewGate({ ...env, GITHUB_REF: ref }, fakeGit), false);
    assert.throws(() => previewName({ ...env, GITHUB_REF: ref }));
  }
  assert.throws(() =>
    previewName({ ...env, GITHUB_EVENT_NAME: "pull_request" }),
  );
  assert.throws(() => previewName({ ...env, AAG_PREVIEW_GATE: "false" }));
  assert.equal(
    previewGate(env, (...a) =>
      a[0] === "diff" ? requestPath + "\0README.md\0" : fakeGit(...a),
    ),
    false,
  );
});
test("preview config is dedicated and cannot inherit production domains or database", () => {
  const base = {
    name: "agent-access-gateway",
    main: "worker/index.js",
    compatibility_date: "2025-11-01",
    routes: ["production.example"],
    vars: { ADMIN_PASSWORD: "fixture-not-used" },
    d1_databases: [
      {
        binding: "DB",
        database_name: "agent-access-gateway",
        database_id: "00000000-0000-4000-8000-000000000000",
      },
    ],
  };
  const cfg = dedicatedConfig(base, name, id);
  assert.equal(cfg.name, name);
  assert.equal(cfg.d1_databases[0].database_id, id);
  assert.equal(cfg.d1_databases[0].database_name, name);
  assert(!("routes" in cfg) && !("vars" in cfg));
  assert.throws(() => dedicatedConfig(base, "agent-access-gateway", id));
  assert.throws(() =>
    dedicatedConfig(base, name, base.d1_databases[0].database_id),
  );
  assert.throws(() =>
    dedicatedConfig({ ...base, name: "other-app" }, name, id),
  );
  const url = "https://" + name + ".example.workers.dev";
  assert.equal(previewOrigin("Uploaded\n  " + url + "\n", name), url);
  assert.throws(() =>
    previewOrigin("https://agent-access-gateway.example.workers.dev", name),
  );
});

test("isolated browser acceptance waits for correct HTTPS Worker before any authenticated request", async () => {
  const origin = "https://" + name + ".example.workers.dev";
  const statuses = [404, 200];
  const seen = [];
  await waitForPreview(
    origin,
    name,
    async (url, opt) => {
      assert.equal(url, origin + "/console/auth/status");
      assert.equal(opt.redirect, "error");
      assert.equal(opt.headers, undefined);
      seen.push(url);
      const status = statuses.shift();
      return status === 404
        ? new Response(null, { status })
        : Response.json({ configured: true, authenticated: false });
    },
    async () => {},
  );
  assert.equal(seen.length, 2);
  await assert.rejects(
    waitForPreview("https://production.example.org", name, () =>
      assert.fail("no network"),
    ),
  );
  await assert.rejects(
    waitForPreview(
      origin,
      name,
      () => Response.json({ configured: false, authenticated: false }),
      async () => {},
    ),
    /did not become ready/,
  );
});
