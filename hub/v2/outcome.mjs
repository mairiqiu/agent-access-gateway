import { check, isId } from "./protocol.mjs";
// Only observations, never execution authority. Same subject+result returns original server timestamp after a lost response.
// A Hub administrator cannot synthesize these fields via the management API. A signed report is a host assertion, not independent attestation.
export async function recordOutcome(db, p, now) {
  check(isId(p.session_id) && isId(p.subject_id));
  let table,
    filter,
    args,
    transition = "host_outcome IS NULL";
  if (p.kind === "session") {
    check(
      p.result === "stopped" &&
        p.session_id === p.subject_id &&
        p.resource_id === undefined &&
        p.mode === undefined &&
        p.action === undefined,
    );
    table = "sessions";
    filter =
      "id=? AND device_id=? AND granted=1 AND (status IN ('revoked','expired') OR (status='active' AND expires_at<=?))";
    args = [p.subject_id, p.device_id, now];
  } else if (p.kind === "directory") {
    check(
      ["mounted", "removed"].includes(p.result) &&
        isId(p.resource_id) &&
        ["ro", "rw"].includes(p.mode) &&
        p.action === undefined,
    );
    table = "requests";
    filter =
      "id=? AND device_id=? AND session_id=? AND resource_id=? AND mode=? AND kind='directory' AND granted=1";
    args = [p.subject_id, p.device_id, p.session_id, p.resource_id, p.mode];
    if (p.result === "mounted") {
      filter +=
        " AND status='approved' AND expires_at>? AND id IN(SELECT id FROM eligible_requests WHERE id=?)";
      args.push(now, p.subject_id);
    } else {
      filter +=
        " AND (status IN ('revoked','expired') OR (status='approved' AND expires_at<=?))";
      args.push(now);
      transition = "(host_outcome IS NULL OR host_outcome='mounted')";
    }
  } else {
    check(
      p.kind === "command" &&
        ["completed", "failed"].includes(p.result) &&
        isId(p.resource_id) &&
        p.action === "fixture-stat" &&
        p.mode === undefined,
    );
    table = "requests";
    filter =
      "id=? AND device_id=? AND session_id=? AND resource_id=? AND action=? AND kind='command' AND status='consumed'";
    args = [p.subject_id, p.device_id, p.session_id, p.resource_id, p.action];
  }
  const record =
    (await db.one(
      "UPDATE " +
        table +
        " SET host_outcome=?,host_outcome_at=? WHERE " +
        filter +
        " AND " +
        transition +
        " RETURNING host_outcome_at",
      p.result,
      now,
      ...args,
    )) ||
    (await db.one(
      "SELECT host_outcome_at FROM " +
        table +
        " WHERE " +
        filter +
        " AND host_outcome=?",
      ...args,
      p.result,
    ));
  check(record, 409, "invalid_outcome");
  return {
    status: "recorded",
    session_id: p.session_id,
    kind: p.kind,
    subject_id: p.subject_id,
    result: p.result,
    recorded_at: record.host_outcome_at,
  };
}
