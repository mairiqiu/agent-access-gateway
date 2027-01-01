import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const requestPath = ".release/request.json";
const shaRE = /^[a-f0-9]{40}$/;
const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

// A release request is deliberately a separate one-file, one-commit main push.
// Check the whole push, not a reusable request file left over from a prior release.
export function gate(
  env,
  git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
) {
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main")
    return "";
  const before = env.BEFORE_SHA,
    after = env.GITHUB_SHA;
  if (
    !shaRE.test(before || "") ||
    !shaRE.test(after || "") ||
    /^0+$/.test(before)
  )
    return "";
  if (git("rev-parse", "HEAD").trim() !== after)
    throw Error("release gate checkout mismatch");
  if (git("show", "-s", "--format=%P", after).trim() !== before) return "";
  if (
    git("diff", "--name-only", "--no-renames", "-z", before, after) !==
    requestPath + "\0"
  )
    return "";
  const raw = git("show", after + ":" + requestPath);
  if (raw.length > 256) throw Error("release request too long");
  const r = JSON.parse(raw);
  if (
    !r ||
    Array.isArray(r) ||
    Object.keys(r).length !== 1 ||
    typeof r.version !== "string" ||
    !semver.test(r.version) ||
    r.version.length > 32
  ) {
    throw Error('expected exactly {"version":"MAJOR.MINOR.PATCH"}');
  }
  const pkg = JSON.parse(git("show", after + ":package.json"));
  if (r.version !== pkg.version)
    throw Error("release request does not match package.json version");
  return r.version;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const version = gate(process.env);
  appendFileSync(process.env.GITHUB_OUTPUT, "version=" + version + "\n");
  console.log(
    version
      ? "Explicit release request recognized: v" + version
      : "No explicit release request in this push.",
  );
}
