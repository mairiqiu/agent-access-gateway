import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalLink,
  parseFocusHash,
  canonicalApprovalOrigin,
} from "../shared/approval-links.mjs";
test("approval links are strict view-only fragments, not redirects", () => {
  const id = "a".repeat(64),
    origin = "https://gateway.owner-fixture.dev";
  assert.equal(
    approvalLink(origin, "/private-42", { kind: "pair", id }),
    origin + "/private-42#pair=" + id,
  );
  assert.deepEqual(parseFocusHash("#grant=" + id), { kind: "grant", id });
  for (const bad of [
    "#pair=" + id + "&next=/",
    "https://evil.example/#pair=" + id,
    "#pair=invalid",
    "#grant=" + id.toUpperCase(),
    "#pair=" + id + "%0A",
    "#approve=" + id,
    "#pair=%61" + id.slice(1),
  ])
    assert.equal(parseFocusHash(bad), null);
  for (const bad of [
    "https://127.0.0.1",
    "https://[::1]",
    "https://demo.local",
    "http://gateway.owner-fixture.dev",
    "https://gateway.owner-fixture.dev/",
    "https://gateway.owner-fixture.dev:443",
    "https://user@gateway.owner-fixture.dev",
    "https://gateway.owner-fixture.dev?next=foo",
  ])
    assert.equal(canonicalApprovalOrigin(bad), null);
  assert.equal(
    approvalLink(origin, "//evil.example", { kind: "pair", id }),
    null,
  );
  assert.equal(approvalLink(origin, "/console", { kind: "delete", id }), null);
});
