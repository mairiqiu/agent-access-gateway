// The fragment contains only a view selector and a non-secret record ID.
// It is never a credential, a redirect target, or permission to approve.
const idRE = /^[a-f0-9]{64}$/;
export function validFocus(kind, id) {
  return (
    (kind === "pair" || kind === "grant") &&
    typeof id === "string" &&
    idRE.test(id)
  );
}
export function parseFocusHash(hash) {
  if (typeof hash !== "string") return null;
  const m = /^#(pair|grant)=([a-f0-9]{64})$/.exec(hash);
  return m ? { kind: m[1], id: m[2] } : null;
}
export function canonicalApprovalOrigin(raw) {
  if (
    typeof raw !== "string" ||
    raw.length > 270 ||
    !/^https:\/\/[a-z0-9.-]+$/i.test(raw)
  )
    return null;
  try {
    const u = new URL(raw);
    const h = u.hostname,
      labels = h.split(".");
    if (
      u.origin !== raw ||
      labels.length < 2 ||
      h.length > 253 ||
      !labels.every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)) ||
      !/^[a-z]{2,63}$/.test(labels.at(-1)) ||
      /(?:^|\.)(?:localhost|local|localdomain|lan|home|internal|intranet|invalid|test|onion|alt|arpa)$/.test(
        h,
      )
    )
      return null;
    return u.origin;
  } catch {
    return null;
  }
}
export function approvalLink(origin, adminPath, target = null) {
  const base = canonicalApprovalOrigin(origin);
  if (
    !base ||
    typeof adminPath !== "string" ||
    !/^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(adminPath)
  )
    return null;
  if (target && !validFocus(target.kind, target.id)) return null;
  return base + adminPath + (target ? "#" + target.kind + "=" + target.id : "");
}
