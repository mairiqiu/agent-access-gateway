import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const shaRE = /^[a-f0-9]{40}$/;
export const releaseAssets = [
  "aag-linux-amd64",
  "aag-linux-arm64",
  "aag-darwin-amd64",
  "aag-darwin-arm64",
  "aag-windows-amd64.exe",
  "aag-windows-arm64.exe",
  "linux-installer.tar.gz",
  "SHA256SUMS",
].sort();

export function currentState(ref, release, sha, tag, expectedDigests) {
  if (
    ref &&
    (ref.ref !== "refs/tags/" + tag ||
      ref.object?.type !== "commit" ||
      ref.object?.sha !== sha)
  ) {
    throw Error(
      "version tag already exists at another target; never overwrite",
    );
  }
  if (!release) return ref ? "tag-only" : "missing";
  const names = release.assets?.map((a) => a.name).sort();
  if (
    !ref ||
    release.tag_name !== tag ||
    release.draft ||
    release.prerelease ||
    !Array.isArray(names) ||
    JSON.stringify(names) !== JSON.stringify(releaseAssets) ||
    release.assets.some((a) => a.state !== "uploaded" || !(a.size > 0))
  ) {
    throw Error(
      "existing release is incomplete or unexpected; inspect manually, never overwrite",
    );
  }
  if (
    expectedDigests &&
    release.assets.some((a) => expectedDigests[a.name] !== a.digest)
  )
    throw Error(
      "existing release digest differs from local build, or is unavailable; never overwrite",
    );
  return "published";
}

export async function publish(env, request = fetch, expectedDigests) {
  const repo = env.GITHUB_REPOSITORY,
    sha = env.GITHUB_SHA,
    version = env.VERSION;
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "") ||
    !shaRE.test(sha || "") ||
    !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(
      version || "",
    ) ||
    !env.GH_TOKEN
  )
    throw Error("invalid publishing context");
  const tag = "v" + version,
    base = "https://api.github.com/repos/" + repo;
  async function api(path, body) {
    const r = await request(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + env.GH_TOKEN,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!body && r.status === 404) return null;
    if (!r.ok)
      throw Error("GitHub release preflight failed (HTTP " + r.status + ")");
    return r.json();
  }
  const ref = await api("/git/ref/tags/" + tag);
  let release = await api("/releases/tags/" + tag);
  if (!release) {
    // The published-by-tag endpoint can omit drafts. A draft in the release
    // list is not a new version: stop for an owner rather than creating another.
    for (let page = 1; page <= 20; page++) {
      const batch = await api("/releases?per_page=100&page=" + page);
      if (!Array.isArray(batch)) throw Error("release list unavailable");
      const match = batch.find((entry) => entry.tag_name === tag);
      if (match) {
        release = match;
        break;
      }
      if (batch.length < 100) break;
      if (page === 20) throw Error("release list too long; inspect manually");
    }
  }
  const state = currentState(ref, release, sha, tag, expectedDigests);
  if (state === "published") return { publish: false, tag };
  if (state === "missing") {
    const created = await api("/git/refs", { ref: "refs/tags/" + tag, sha });
    if (currentState(created, null, sha, tag) !== "tag-only")
      throw Error("unexpected tag creation response");
  }
  return { publish: true, tag };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const expectedDigests = Object.fromEntries(
    releaseAssets.map((name) => [
      name,
      "sha256:" +
        createHash("sha256")
          .update(readFileSync("dist/" + name))
          .digest("hex"),
    ]),
  );
  const r = await publish(process.env, fetch, expectedDigests);
  if (!r.publish) {
    console.log(
      "Complete release already exists at this commit: " +
        r.tag +
        "; unchanged.",
    );
  } else {
    // All artifacts are built before creating the lightweight tag. A failed upload
    // will never be overwritten automatically; a tag existing alone is retryable.
    execFileSync(
      "gh",
      [
        "release",
        "create",
        r.tag,
        "--verify-tag",
        "--title",
        "Agent Access Gateway " + r.tag,
        "--generate-notes",
        ...releaseAssets.map((f) => "dist/" + f),
      ],
      { stdio: "inherit" },
    );
  }
}
