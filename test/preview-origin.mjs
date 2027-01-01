// Tests may target only the dedicated disposable Cloudflare preview origin.
export function checkedPreviewOrigin(raw) {
  if (
    typeof raw !== "string" ||
    !/^https:\/\/agent-access-gateway-preview-[0-9]+-[0-9]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(
      raw,
    )
  ) {
    throw Error(
      "preview requires an exact dedicated HTTPS Workers preview origin",
    );
  }
  const url = new URL(raw);
  if (
    url.origin !== raw.replace(/\/$/, "") ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw Error("invalid preview origin");
  return url.origin;
}
