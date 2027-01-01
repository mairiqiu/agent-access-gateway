import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export const requestPath = ".preview/request.json";
const shaRE = /^[a-f0-9]{40}$/;
export function previewGate(
  env,
  git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
) {
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/feature/ui-preview"
  )
    return false;
  const before = env.BEFORE_SHA,
    after = env.GITHUB_SHA;
  if (
    !shaRE.test(before || "") ||
    !shaRE.test(after || "") ||
    /^0+$/.test(before)
  )
    return false;
  if (git("rev-parse", "HEAD").trim() !== after)
    throw Error("preview checkout mismatch");
  if (git("show", "-s", "--format=%P", after).trim() !== before) return false;
  if (
    git("diff", "--name-only", "--no-renames", "-z", before, after) !==
    requestPath + "\0"
  )
    return false;
  const raw = git("show", after + ":" + requestPath);
  if (raw.length > 128) throw Error("oversize preview request");
  const data = JSON.parse(raw);
  if (
    !data ||
    Array.isArray(data) ||
    Object.keys(data).length !== 1 ||
    data.purpose !== "isolated-ui-acceptance"
  )
    throw Error("invalid explicit preview purpose");
  return true;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const ready = previewGate(process.env);
  appendFileSync(process.env.GITHUB_OUTPUT, "accepted=" + ready + "\n");
  console.log(
    ready
      ? "Explicit disposable preview accepted."
      : "No isolated preview request.",
  );
}
