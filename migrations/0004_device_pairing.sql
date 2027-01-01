-- Only a device's public proof-derived fingerprint is stored during pairing.
-- No unapproved credential is ever stored in devices. No change to legacy
-- devices, approval grants, or owner session schema.
CREATE TABLE device_pairs (
 id TEXT PRIMARY KEY,
 origin TEXT NOT NULL,
 generation TEXT NOT NULL,
 instance TEXT NOT NULL,
 device TEXT NOT NULL,
 os TEXT NOT NULL CHECK(os='linux'),
 arch TEXT NOT NULL CHECK(arch IN ('amd64','arm64')),
 state TEXT NOT NULL CHECK(state IN ('pending','approved','registered','denied','revoked','conflict')),
 created INTEGER NOT NULL,
 until INTEGER NOT NULL
);
CREATE INDEX pair_expiry ON device_pairs(state,until);
CREATE INDEX pair_device ON device_pairs(device,state,until);
CREATE INDEX pair_created ON device_pairs(created DESC);
CREATE TABLE pair_tombstones (
 id TEXT PRIMARY KEY,
 origin TEXT NOT NULL,
 device TEXT NOT NULL,
 until INTEGER NOT NULL
);
CREATE INDEX pair_tombstone_expiry ON pair_tombstones(until);
CREATE TABLE pair_join_config (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 salt TEXT,
 verifier TEXT,
 generation TEXT NOT NULL,
 updated INTEGER NOT NULL,
 CHECK((enabled=1 AND salt IS NOT NULL AND verifier IS NOT NULL) OR
       (enabled=0 AND salt IS NULL AND verifier IS NULL))
);
CREATE TABLE pair_limits (
 bucket TEXT PRIMARY KEY,
 started INTEGER NOT NULL,
 count INTEGER NOT NULL,
 last TEXT NOT NULL
);
CREATE INDEX pair_limit_expiry ON pair_limits(started);
CREATE TRIGGER pair_created_audit AFTER INSERT ON device_pairs BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device-pair',NEW.id,NEW.device||' / '||NEW.state);
END;
CREATE TRIGGER pair_state_audit AFTER UPDATE OF state ON device_pairs WHEN OLD.state!=NEW.state BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device-pair',NEW.id,NEW.device||' / '||NEW.state);
END;

CREATE TRIGGER pair_evicted_audit AFTER DELETE ON device_pairs WHEN OLD.state='pending' AND OLD.until>unixepoch() BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device-pair',OLD.id,OLD.device||' / evicted');
END;
CREATE TRIGGER device_removed_audit AFTER DELETE ON devices WHEN OLD.enabled=0 BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device',OLD.id,'removed');
END;
CREATE TABLE maintenance_gate (
 id INTEGER PRIMARY KEY CHECK(id=1),
 last INTEGER NOT NULL
);
CREATE INDEX grant_expiration ON grants(state,until);
CREATE INDEX grant_parent ON grants(parent);
CREATE INDEX legacy_enroll_expiration ON devices(enroll_until) WHERE cred_hash IS NULL;
CREATE INDEX audit_time ON events(at);
CREATE TRIGGER audit_field_bound BEFORE INSERT ON events WHEN length(NEW.kind)>64 OR length(NEW.subject)>128 OR length(NEW.detail)>256 BEGIN
 SELECT RAISE(ABORT,'audit field too long');
END;
