// Portable Hub policy/domain layer. The adapter provides AtomicStore (store.d.ts), a clock and a notifier.
import { recordOutcome } from "./outcome.mjs";
import {
  fields,
  check,
  bad,
  isId,
  isFP,
  matchCode,
  pairMAC,
  rand,
  name,
  pathOk,
  keyBytes,
  fingerprint,
  sshFP,
  unpack,
  verifyHost,
  b64u,
} from "./protocol.mjs";
const ttl = (x, max) => Number.isSafeInteger(x) && x >= 1 && x <= max;
const asID = (id) => {
  check(isId(id));
  return id;
};
const found = (r) => {
  check(r, 403, "denied");
  return r;
};
const change = (r) => {
  check(r, 409, "stale_or_conflicting");
  return r;
};
const cols = {
  devices: "id,name,fingerprint,status,created_at,expires_at",
  agents: "id,name,fingerprint,status,created_at",
  policies: "*",
  resources:
    "*,CASE WHEN kind='directory' THEN '/aag/grants/'||id END AS mount_path",
  sessions:
    "id,device_id,agent_id,fingerprint,workspace,policy_id,status,expires_at,created_at,host_outcome,host_outcome_at",
  requests:
    "id,device_id,agent_id,session_id,policy_id,resource_id,kind,path,mount_path,action,mode,status,expires_at,created_at,host_outcome,host_outcome_at",
  audit:
    "cast(seq as text) AS id,kind,subject,detail,at*1000 AS at,device_id,agent_id,session_id,resource_id,mode,action",
};
export class Hub {
  /** @param {import('./store.d.ts').AtomicStore} db */
  constructor(
    db,
    {
      clock = Date.now,
      signer,
      pairKey,
      notify = async () => {},
      pendingCap = 100,
      auditCap = 10000,
      auditDays = 30,
      pairHours = 24,
      leaseSeconds = 30,
    } = {},
  ) {
    Object.assign(this, {
      db,
      clock,
      signer,
      pairKey,
      notify,
      pendingCap,
      auditCap,
      auditDays,
      pairHours,
      leaseMs:
        (Number.isSafeInteger(leaseSeconds) &&
        leaseSeconds >= 10 &&
        leaseSeconds <= 30
          ? leaseSeconds
          : 30) * 1000,
    });
  }
  async limits() {
    await this.db.run(
      "UPDATE settings SET pending_cap=?,audit_cap=?,audit_days=? WHERE id=1 AND (pending_cap!=? OR audit_cap!=? OR audit_days!=?)",
      this.pendingCap,
      this.auditCap,
      this.auditDays,
      this.pendingCap,
      this.auditCap,
      this.auditDays,
    );
  }
  async rate(bucket, cap, ms = 60000) {
    const win = Math.floor(this.clock() / ms) * ms;
    let r = await this.db.one(
      "INSERT INTO rates(bucket,window,n) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET window=excluded.window,n=CASE WHEN rates.window!=excluded.window THEN 1 ELSE rates.n+1 END WHERE rates.window!=excluded.window OR rates.n<? RETURNING n",
      bucket,
      win,
      cap,
    );
    check(r, 429, "rate_limited");
  }
  async pair(b, src) {
    fields(b, ["name", "public_key", "matching_code"]);
    check(name(b.name));
    const bytes = keyBytes(b.public_key);
    await this.rate("pair-global", 100, 60000);
    await this.rate("pair:" + src, 8, 60000);
    check(matchCode(b.matching_code), 403, "denied");
    const verifier = await pairMAC(this.pairKey, b.matching_code);
    const t = this.clock(),
      id = rand(),
      fp = await fingerprint(bytes);
    // Compare current verifier in SAME statement that creates the proposal. A wrong code creates no proposal or audit record.
    const row = await this.db.one(
      "INSERT INTO devices(id,name,public_key,fingerprint,status,created_at,expires_at) SELECT ?,?,?,?,'pending',?,? FROM settings WHERE id=1 AND pair_verifier=? ON CONFLICT(public_key) DO NOTHING RETURNING id,status",
      id,
      b.name,
      b.public_key,
      fp,
      t,
      t + this.pairHours * 3600000,
      verifier,
    );
    const result =
      row ||
      (await this.db.one(
        "SELECT d.id,d.status FROM devices d,settings c WHERE c.id=1 AND c.pair_verifier=? AND d.public_key=? AND (d.status='trusted' OR (d.status='pending' AND d.expires_at>?))",
        verifier,
        b.public_key,
        t,
      ));
    found(result);
    if (row) await this.notify("device", row.id);
    return {
      device_id: result.id,
      status: result.status,
      hub_public_key: this.signer.pub,
    };
  }
  async peer(path, body, src) {
    const p = unpack(body);
    check(
      isId(p.device_id) &&
        isId(p.nonce) &&
        Number.isSafeInteger(p.issued_at) &&
        Math.abs(this.clock() - p.issued_at) <= 30000,
      403,
      "denied",
    );
    const op = path.split("/").at(-1),
      schemas = {
        outcome: [
          ["session_id", "kind", "subject_id", "result"],
          ["resource_id", "mode", "action"],
        ],
        status: [[]],
        "key-check": [["fingerprint"]],
        "session-open": [["fingerprint"], ["resume_session_id"]],
        lease: [["session_id"]],
        request: [["session_id", "kind", "resource_id", "mode", "ttl_seconds"]],
        consume: [["session_id", "request_id"]],
      };
    check(
      path === "/api/v2/host/" + op && Object.hasOwn(schemas, op),
      404,
      "not_found",
    );
    fields(
      p,
      ["device_id", "nonce", "issued_at", ...schemas[op][0]],
      schemas[op][1] || [],
    );
    await this.rate("host-ingress:" + src, 600, 60000);
    const dev = found(
      await this.db.one(
        "SELECT public_key,status,expires_at FROM devices WHERE id=?",
        p.device_id,
      ),
    );
    await verifyHost(dev.public_key, path, body);
    const t = this.clock();
    check(Math.abs(t - p.issued_at) <= 30000, 403, "denied");
    check(
      dev.status === "trusted" ||
        (op === "outcome" &&
          dev.status === "revoked" &&
          p.result !== "mounted") ||
        (op === "status" && dev.status === "pending" && dev.expires_at > t),
      403,
      "denied",
    );
    // Reuse durable replay rows as the per-host rolling lease limiter: an idle
    // session does not write, and a valid lease no longer updates a second
    // counter. Count all accepted signed operations, not just leases; this is
    // stricter than the old 240 leases/minute budget. Admission and insert
    // are atomic on the primary. Duplicate proofs never refresh nonce expiry.
    if (op === "lease") {
      const cap = 240,
        recent = t + 5000;
      const n = await this.db.run(
        "INSERT OR IGNORE INTO nonces(device_id,nonce,expires_at) SELECT ?,?,? WHERE (SELECT count(*) FROM (SELECT 1 FROM nonces WHERE device_id=? AND expires_at>? LIMIT ?))<?",
        p.device_id,
        p.nonce,
        t + 65000,
        p.device_id,
        recent,
        cap,
        cap,
      );
      if (!n) {
        const seen = await this.db.one(
          "SELECT nonce FROM nonces WHERE device_id=? AND nonce=?",
          p.device_id,
          p.nonce,
        );
        bad(seen ? 409 : 429, seen ? "replay" : "rate_limited");
      }
    } else {
      await this.rate("host:" + p.device_id, 100, 60000);
      check(
        await this.db.run(
          "INSERT OR IGNORE INTO nonces(device_id,nonce,expires_at) VALUES(?,?,?)",
          p.device_id,
          p.nonce,
          t + 65000,
        ),
        409,
        "replay",
      );
    }
    const base = { device_id: p.device_id, nonce: p.nonce };
    let out;
    if (op === "outcome") out = await recordOutcome(this.db, p, t);
    if (op === "status") out = { status: dev.status };
    if (op === "key-check" || op === "session-open") {
      check(isFP(p.fingerprint));
      const a = found(
        await this.db.one(
          "SELECT a.id FROM agents a,devices d WHERE a.fingerprint=? AND a.status='enabled' AND d.id=? AND d.status='trusted'",
          p.fingerprint,
          p.device_id,
        ),
      );
      if (op === "key-check") {
        out = { status: "trusted", agent_id: a.id, fingerprint: p.fingerprint };
      } else {
        let s;
        if (Object.hasOwn(p, "resume_session_id"))
          s = found(
            await this.db.one(
              "SELECT * FROM eligible_sessions WHERE id=? AND device_id=? AND agent_id=? AND fingerprint=? AND status IN ('active','pending') AND expires_at>?",
              asID(p.resume_session_id),
              p.device_id,
              a.id,
              p.fingerprint,
              t,
            ),
          );
        else {
          s = found(
            await this.db.one(
              `INSERT INTO sessions(id,device_id,agent_id,policy_id,fingerprint,workspace,status,expires_at,created_at)
   SELECT ?,p.device_id,p.agent_id,p.id,a.fingerprint,'a'||a.id,CASE p.effect WHEN 'allow' THEN 'active' ELSE 'pending' END,?+p.max_ttl_seconds*1000,?
   FROM policies p JOIN devices d ON p.device_id=d.id AND d.status='trusted' JOIN agents a ON p.agent_id=a.id AND a.status='enabled'
   WHERE p.device_id=? AND p.agent_id=? AND p.kind='session' AND p.mode='shell' AND p.status='enabled' AND p.effect IN ('allow','ask') AND (SELECT count(*) FROM sessions x WHERE x.device_id=p.device_id AND x.agent_id=p.agent_id AND x.status IN ('pending','active') AND x.expires_at>?)<8 AND (SELECT count(*) FROM sessions x WHERE x.device_id=p.device_id AND x.status IN ('pending','active') AND x.expires_at>?)<64 RETURNING *`,
              rand(),
              t,
              t,
              p.device_id,
              a.id,
              t,
              t,
            ),
          );
          if (s.status === "pending") await this.notify("session", s.id);
        }
        out = this.sview(s);
      }
    }
    if (["lease", "request", "consume"].includes(op)) {
      const sid = asID(p.session_id);
      const s = found(
        await this.db.one(
          "SELECT * FROM eligible_sessions WHERE id=? AND device_id=? AND status IN ('pending','active') AND expires_at>?",
          sid,
          p.device_id,
          t,
        ),
      );
      if (op === "lease") {
        out = this.sview(s);
        if (s.status === "active") {
          const grants = await this.db.all(
            "SELECT id AS request_id,resource_id,path,mount_path,mode,expires_at FROM eligible_requests WHERE session_id=? AND device_id=? AND kind='directory' AND status='approved' AND expires_at>? ORDER BY resource_id,id",
            sid,
            p.device_id,
            t,
          );
          out.lease_until = Math.min(
            t + this.leaseMs,
            s.expires_at,
            ...grants.map((g) => g.expires_at),
          );
          out.grants = grants;
        }
      } else if (op === "request") {
        check(s.status === "active", 403, "denied");
        asID(p.resource_id);
        check(
          ((p.kind === "directory" && ["ro", "rw"].includes(p.mode)) ||
            (p.kind === "command" && p.mode === "once")) &&
            ttl(p.ttl_seconds, p.kind === "command" ? 300 : 86400),
        );
        const q = found(
          await this.db.one(
            `INSERT INTO requests(id,device_id,agent_id,session_id,policy_id,resource_id,kind,path,mount_path,action,mode,status,expires_at,created_at)
   SELECT ?,s.device_id,s.agent_id,s.id,p.id,r.id,r.kind,r.path,CASE r.kind WHEN 'directory' THEN '/aag/grants/'||r.id END,r.action,p.mode,CASE p.effect WHEN 'allow' THEN 'approved' ELSE 'pending' END,min(s.expires_at,?+?*1000),?
   FROM eligible_sessions s JOIN resources r ON r.device_id=s.device_id AND r.status='enabled' JOIN policies p ON p.resource_id=r.id AND p.device_id=s.device_id AND p.agent_id=s.agent_id AND p.kind=r.kind AND p.status='enabled'
   WHERE s.id=? AND s.device_id=? AND s.status='active' AND s.expires_at>? AND r.id=? AND r.kind=? AND p.mode=? AND p.effect IN ('allow','ask') AND (r.kind!='command' OR p.effect='ask') AND ?<=min(p.max_ttl_seconds,r.max_ttl_seconds)
    AND NOT EXISTS(SELECT 1 FROM requests x WHERE x.session_id=s.id AND x.resource_id=r.id AND x.status IN ('pending','approved') AND x.expires_at>?)
    AND (SELECT count(*) FROM requests x WHERE x.session_id=s.id AND x.status IN ('pending','approved') AND x.expires_at>?)<32 RETURNING *`,
            rand(),
            t,
            p.ttl_seconds,
            t,
            sid,
            p.device_id,
            t,
            p.resource_id,
            p.kind,
            p.mode,
            p.ttl_seconds,
            t,
            t,
          ),
        );
        if (q.status === "pending") await this.notify("request", q.id);
        out = {
          status: q.status,
          request_id: q.id,
          session_id: s.id,
          expires_at: q.expires_at,
        };
      } else {
        // Centralized single-primary compare-and-set. Response loss burns the capability.
        const q = found(
          await this.db.one(
            `UPDATE requests SET status='consumed' WHERE id=? AND device_id=? AND session_id=? AND status='approved' AND kind='command' AND action='fixture-stat' AND expires_at>? AND id IN(SELECT id FROM eligible_requests WHERE id=?) AND EXISTS(SELECT 1 FROM eligible_sessions WHERE id=? AND status='active' AND expires_at>?) RETURNING *`,
            asID(p.request_id),
            p.device_id,
            sid,
            t,
            p.request_id,
            sid,
            t,
          ),
        );
        out = {
          status: "consumed",
          session_id: sid,
          agent_id: s.agent_id,
          fingerprint: s.fingerprint,
          request_id: q.id,
          resource_id: q.resource_id,
          action: q.action,
          expires_at: Math.min(t + 15000, q.expires_at, s.expires_at),
        };
      }
    }
    return {
      status: out.status === "pending" ? 202 : 200,
      body: await this.signer.sign(path, { ...base, ...out }),
    };
  }
  sview(s) {
    return {
      status: s.status,
      session_id: s.id,
      agent_id: s.agent_id,
      fingerprint: s.fingerprint,
      workspace: s.workspace,
      expires_at: s.expires_at,
    };
  }
  async admin(method, parts, b, url) {
    const [table, id, decision] = parts,
      db = this.db,
      t = this.clock();
    if (table === "pairing" && parts.length === 1) {
      if (method === "GET")
        return {
          configured: !!(
            await db.one("SELECT pair_verifier FROM settings WHERE id=1")
          )?.pair_verifier,
        };
      check(method === "POST", 405);
      let code;
      const generate = b.generate === true;
      fields(b, [generate ? "generate" : "matching_code"]);
      code = generate
        ? b64u(crypto.getRandomValues(new Uint8Array(24)))
        : b.matching_code;
      check(matchCode(code));
      await db.batch([
        {
          sql: "UPDATE settings SET pair_verifier=? WHERE id=1",
          args: [await pairMAC(this.pairKey, code)],
        },
        {
          sql: "INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'pairing','owner','rotated')",
          args: [],
        },
      ]);
      return { configured: true, ...(generate && { matching_code: code }) };
    }
    check(Object.hasOwn(cols, table), 404, "not_found");
    if (parts.length === 1 && method === "GET") {
      const n = url.searchParams.get("limit") || "50",
        cursor = url.searchParams.get("cursor"),
        status = url.searchParams.get("status");
      check(
        /^(?:[1-9][0-9]?|100)$/.test(n) &&
          (!cursor ||
            (/^\d{1,16}$/.test(cursor) && Number.isSafeInteger(+cursor))) &&
          (!status || (table !== "audit" && /^[a-z]{1,12}$/.test(status))),
      );
      let rows = await db.all(
        "SELECT rowid AS page_cursor," +
          cols[table] +
          " FROM " +
          (table === "audit" ? "events" : table) +
          " WHERE rowid<? " +
          (status ? "AND status=? " : "") +
          "ORDER BY rowid DESC LIMIT ?",
        cursor ? +cursor : Number.MAX_SAFE_INTEGER,
        ...(status ? [status] : []),
        +n + 1,
      );
      let more = rows.length > +n;
      rows = rows.slice(0, +n);
      return {
        items: rows.map(({ page_cursor, ...row }) => row),
        next_cursor: more ? String(rows.at(-1).page_cursor) : null,
      };
    }
    if (parts.length === 1 && method === "POST") {
      const k = rand();
      if (table === "agents") {
        fields(b, ["name", "public_key"]);
        check(name(b.name));
        change(
          await db.run(
            "INSERT OR IGNORE INTO agents(id,name,fingerprint,status,created_at) VALUES(?,?,?,'enabled',?)",
            k,
            b.name,
            await sshFP(b.public_key),
            t,
          ),
        );
        return { id: k, status: "enabled" };
      }
      if (table === "resources") {
        fields(
          b,
          ["device_id", "name", "kind", "max_mode", "max_ttl_seconds"],
          ["path", "action"],
        );
        asID(b.device_id);
        check(name(b.name));
        check(
          (b.kind === "directory" &&
            pathOk(b.path) &&
            !Object.hasOwn(b, "action") &&
            ["ro", "rw"].includes(b.max_mode) &&
            ttl(b.max_ttl_seconds, 86400)) ||
            (b.kind === "command" &&
              b.action === "fixture-stat" &&
              !Object.hasOwn(b, "path") &&
              b.max_mode === "once" &&
              ttl(b.max_ttl_seconds, 300)),
        );
        change(
          await db.run(
            "INSERT INTO resources(id,device_id,name,kind,path,action,max_mode,max_ttl_seconds,created_at) SELECT ?,id,?,?,?,?,?,?,? FROM devices WHERE id=? AND status='trusted'",
            k,
            b.name,
            b.kind,
            b.path ?? null,
            b.action ?? null,
            b.max_mode,
            b.max_ttl_seconds,
            t,
            b.device_id,
          ),
        );
        return { id: k, status: "enabled" };
      }
      if (table === "policies") {
        fields(b, [
          "device_id",
          "agent_id",
          "resource_id",
          "kind",
          "mode",
          "effect",
          "max_ttl_seconds",
        ]);
        asID(b.device_id);
        asID(b.agent_id);
        check(
          ["allow", "ask", "deny"].includes(b.effect) &&
            ttl(b.max_ttl_seconds, b.kind === "command" ? 300 : 86400),
        );
        check(
          (b.kind === "session" &&
            b.resource_id === null &&
            b.mode === "shell") ||
            (b.kind === "directory" &&
              isId(b.resource_id) &&
              ["ro", "rw"].includes(b.mode)) ||
            (b.kind === "command" &&
              isId(b.resource_id) &&
              b.effect !== "allow" &&
              b.mode === "once"),
        );
        change(
          await db.run(
            `INSERT OR IGNORE INTO policies(id,device_id,agent_id,resource_id,kind,mode,effect,max_ttl_seconds,created_at) SELECT ?,d.id,a.id,?,?,?,?,?,? FROM devices d,agents a
   WHERE d.id=? AND d.status='trusted' AND a.id=? AND a.status='enabled' AND (? IS NULL OR EXISTS(SELECT 1 FROM resources r WHERE r.id=? AND r.device_id=d.id AND r.status='enabled' AND r.kind=? AND (r.max_mode=? OR (r.max_mode='rw' AND ?='ro')) AND r.max_ttl_seconds>=?))`,
            k,
            b.resource_id,
            b.kind,
            b.mode,
            b.effect,
            b.max_ttl_seconds,
            t,
            b.device_id,
            b.agent_id,
            b.resource_id,
            b.resource_id,
            b.kind,
            b.mode,
            b.mode,
            b.max_ttl_seconds,
          ),
        );
        return { id: k, status: "enabled" };
      }
    }
    if (
      parts.length === 2 &&
      method === "DELETE" &&
      ["policies", "resources"].includes(table)
    ) {
      asID(id);
      change(
        await db.run(
          "UPDATE " +
            table +
            " SET status='disabled' WHERE id=? AND status='enabled'",
          id,
        ),
      );
      return { id, status: "disabled" };
    }
    if (parts.length === 3 && method === "POST") {
      asID(id);
      fields(b);
      const map = {
        agents: { revoke: ["enabled", "revoked"] },
        devices: {
          approve: ["pending", "trusted"],
          reject: ["pending", "rejected"],
          revoke: ["trusted", "revoked"],
        },
        sessions: {
          approve: ["pending", "active"],
          reject: ["pending", "rejected"],
          revoke: ["active", "revoked"],
        },
        requests: {
          approve: ["pending", "approved"],
          reject: ["pending", "rejected"],
          revoke: ["approved", "revoked"],
        },
      };
      check(
        Object.hasOwn(map, table) && Object.hasOwn(map[table], decision),
        404,
        "not_found",
      );
      const [from, to] = map[table][decision];
      let guard =
        table === "agents" || decision === "revoke" ? "" : " AND expires_at>?";
      if (decision === "approve" && ["sessions", "requests"].includes(table))
        guard += " AND id IN(SELECT id FROM eligible_" + table + ")";
      change(
        await db.run(
          "UPDATE " +
            table +
            " SET status=?" +
            (table === "devices" && to === "trusted"
              ? ",expires_at=NULL"
              : "") +
            " WHERE id=? AND status=?" +
            guard,
          to,
          id,
          from,
          ...(guard.includes(">?") ? [t] : []),
        ),
      );
      return { id, status: to };
    }
    bad(404, "not_found");
  }
  async prune() {
    const t = this.clock();
    await this.limits();
    await this.db.batch(
      [
        ["DELETE FROM nonces WHERE expires_at<=?", t],
        ["DELETE FROM rates WHERE window<?", t - 3600000],
        ["DELETE FROM devices WHERE status='pending' AND expires_at<=?", t],
        [
          "DELETE FROM devices WHERE id IN(SELECT id FROM devices WHERE status='pending' ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET ?)",
          this.pendingCap,
        ],
        [
          "UPDATE sessions SET status='expired' WHERE status IN ('active','pending') AND expires_at<=?",
          t,
        ],
        [
          "UPDATE requests SET status='expired' WHERE status IN ('approved','pending') AND expires_at<=?",
          t,
        ],
        ["DELETE FROM requests WHERE expires_at<?", t - 7 * 86400000],
        [
          "DELETE FROM sessions WHERE expires_at<? AND id NOT IN(SELECT session_id FROM requests)",
          t - 7 * 86400000,
        ],
        [
          "DELETE FROM devices WHERE status='rejected' AND expires_at<?",
          t - 7 * 86400000,
        ],
        ["DELETE FROM events WHERE at<?", t / 1000 - this.auditDays * 86400],
        [
          "DELETE FROM events WHERE seq<=(SELECT seq FROM events ORDER BY seq DESC LIMIT 1 OFFSET ?)",
          this.auditCap,
        ],
        ["DELETE FROM owner_attempts WHERE started<?", t / 1000 - 1800],
        ["DELETE FROM owner_sessions WHERE expires<=?", t / 1000],
      ].map(([sql, ...args]) => ({ sql, args })),
    );
  }
}
