import { test } from "node:test";
import assert from "node:assert/strict";
import { gate } from "../scripts/release-request.mjs";
import {
  currentState,
  publish,
  releaseAssets,
} from "../scripts/release-publish.mjs";
const before = "a".repeat(40),
  after = "b".repeat(40),
  tag = "v0.1.0";
const env = {
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: after,
  BEFORE_SHA: before,
  VERSION: "0.1.0",
  GITHUB_REPOSITORY: "example/test-only",
  GH_TOKEN: "test-only",
};
const fakeGit =
  ({
    changed = ".release/request.json\0",
    parents = before,
    body = '{"version":"0.1.0"}',
    pkg = '{"version":"0.1.0"}',
    head = after,
  } = {}) =>
  (...args) => {
    if (args[0] === "rev-parse") return head;
    if (args[0] === "diff") return changed;
    if (args[1] === "-s") return parents;
    if (args[1]?.endsWith(":package.json")) return pkg;
    if (args[1]?.endsWith(":.release/request.json")) return body;
    throw Error("unexpected git call");
  };
const ref = { ref: "refs/tags/" + tag, object: { type: "commit", sha: after } };
const rel = {
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: releaseAssets.map((name) => ({ name, state: "uploaded", size: 123 })),
};
test("only explicit one-path, one-commit push of matching version may release", () => {
  assert.equal(gate(env, fakeGit()), "0.1.0");
  for (const change of [
    "README.md\0",
    "",
    ".release/request.json\0README.md\0",
  ])
    assert.equal(gate(env, fakeGit({ changed: change })), "");
  assert.equal(gate(env, fakeGit({ parents: before + " " + after })), "");
  assert.equal(gate(env, fakeGit({ parents: after })), "");
  assert.equal(
    gate({ ...env, GITHUB_EVENT_NAME: "pull_request" }, fakeGit()),
    "",
  );
  assert.equal(
    gate({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }, fakeGit()),
    "",
  );
  assert.equal(gate({ ...env, GITHUB_REF: "refs/tags/v0.1.0" }, fakeGit()), "");
  assert.throws(() => gate(env, fakeGit({ body: '{"version":"0.1.1"}' })));
  assert.throws(() =>
    gate(env, fakeGit({ body: '{"version":"0.1.0","cmd":"ignored"}' })),
  );
  assert.throws(() =>
    gate(env, fakeGit({ body: '{"version":"0.1.0;whoami"}' })),
  );
  assert.throws(() => gate(env, fakeGit({ head: before })));
});
test("immutable release states: existing complete is no-op, tag-only can recover, conflicts fail", () => {
  assert.equal(currentState(null, null, after, tag), "missing");
  assert.equal(currentState(ref, null, after, tag), "tag-only");
  assert.equal(currentState(ref, rel, after, tag), "published");
  assert.throws(() => currentState(ref, rel, before, tag));
  assert.throws(() => currentState(ref, { ...rel, draft: true }, after, tag));
  assert.throws(() =>
    currentState(ref, { ...rel, assets: rel.assets.slice(1) }, after, tag),
  );
  assert.throws(() => currentState(null, rel, after, tag));
});
test("preflight only creates absent tag, never edits a release; non-404 errors fail", async () => {
  function oracle(tagState, releaseState, list = []) {
    const calls = [];
    async function mock(url, options) {
      calls.push([url, options.method]);
      const data =
        options.method === "POST"
          ? ref
          : url.includes("/git/ref/")
            ? tagState
            : url.includes("/releases?")
              ? list
              : releaseState;
      if (data == null) return new Response("", { status: 404 });
      if (data === "blocked") return new Response("", { status: 403 });
      if (options.method === "POST")
        assert.deepEqual(JSON.parse(options.body), {
          ref: "refs/tags/" + tag,
          sha: after,
        });
      return Response.json(data);
    }
    return { calls, mock };
  }
  const a = oracle(ref, rel);
  assert.equal((await publish(env, a.mock)).publish, false);
  assert.equal(a.calls.filter((c) => c[1] === "POST").length, 0);
  const b = oracle(null, null);
  assert.equal((await publish(env, b.mock)).publish, true);
  assert.equal(b.calls.filter((c) => c[1] === "POST").length, 1);
  const c = oracle(ref, null);
  assert.equal((await publish(env, c.mock)).publish, true);
  assert.equal(c.calls.filter((c) => c[1] === "POST").length, 0);
  const draft = oracle(ref, null, [{ ...rel, draft: true }]);
  await assert.rejects(() => publish(env, draft.mock));
  assert.equal(draft.calls.filter((c) => c[1] === "POST").length, 0);
  const digests = Object.fromEntries(
    rel.assets.map((a) => [a.name, "sha256:" + "a".repeat(64)]),
  );
  assert.throws(() => currentState(ref, rel, after, tag, digests));
  assert.equal(
    currentState(
      ref,
      {
        ...rel,
        assets: rel.assets.map((a) => ({ ...a, digest: digests[a.name] })),
      },
      after,
      tag,
      digests,
    ),
    "published",
  );
  const d = oracle("blocked", null);
  await assert.rejects(() => publish(env, d.mock));
  assert.equal(d.calls.length, 1);
  await assert.rejects(() =>
    publish({ ...env, GITHUB_EVENT_NAME: "pull_request" }, d.mock),
  );
});
