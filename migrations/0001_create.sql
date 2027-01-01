PRAGMA foreign_keys = ON;
CREATE TABLE agents (id TEXT PRIMARY KEY, pub TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)));
CREATE TABLE devices (id TEXT PRIMARY KEY, enroll_hash TEXT, enroll_until INTEGER NOT NULL, cred_hash TEXT, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)));
CREATE TABLE grants (
 id TEXT PRIMARY KEY,
 agent TEXT NOT NULL REFERENCES agents(id),
 device TEXT NOT NULL REFERENCES devices(id),
 action TEXT NOT NULL CHECK(action IN ('login','root-status')),
 state TEXT NOT NULL CHECK(state IN ('pending','allowed','denied','revoked','consumed','expired')),
 created INTEGER NOT NULL, until INTEGER NOT NULL,
 parent TEXT REFERENCES grants(id),
 result TEXT CHECK(result IN ('ok','failed'))
);
CREATE INDEX recent_grants ON grants(created DESC);
CREATE INDEX device_decision ON grants(device,agent,action,state,until);
CREATE UNIQUE INDEX one_pending ON grants(agent,device,action) WHERE state='pending';
CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TRIGGER ga AFTER INSERT ON grants BEGIN INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'request',NEW.id,NEW.agent||' / '||NEW.device||' / '||NEW.action); END;
CREATE TRIGGER gu AFTER UPDATE ON grants WHEN OLD.state != NEW.state OR OLD.result IS NOT NEW.result BEGIN INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'decision',NEW.id,NEW.state||coalesce('/'||NEW.result,'')); END;
CREATE TRIGGER ai AFTER INSERT ON agents BEGIN INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'agent',NEW.id,'registered'); END;
CREATE TRIGGER di AFTER INSERT ON devices BEGIN INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device',NEW.id,'created'); END;
CREATE TRIGGER de AFTER UPDATE OF cred_hash ON devices WHEN OLD.cred_hash IS NULL AND NEW.cred_hash IS NOT NULL BEGIN INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device',NEW.id,'enrolled'); END;
CREATE TRIGGER ar AFTER UPDATE OF enabled ON agents WHEN NEW.enabled!=OLD.enabled BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'agent',NEW.id,CASE NEW.enabled WHEN 1 THEN 'enabled' ELSE 'disabled' END);
 UPDATE grants SET state='revoked' WHERE agent=NEW.id AND NEW.enabled=0 AND state IN ('pending','allowed'); END;
CREATE TRIGGER dr AFTER UPDATE OF enabled ON devices WHEN NEW.enabled!=OLD.enabled BEGIN
 INSERT INTO events(at,kind,subject,detail) VALUES(unixepoch(),'device',NEW.id,CASE NEW.enabled WHEN 1 THEN 'enabled' ELSE 'disabled' END);
 UPDATE grants SET state='revoked' WHERE device=NEW.id AND NEW.enabled=0 AND state IN ('pending','allowed'); END;
CREATE TRIGGER cascade_login AFTER UPDATE OF state ON grants WHEN OLD.action='login' AND NEW.state='revoked' BEGIN
 UPDATE grants SET state='revoked' WHERE device=NEW.device AND agent=NEW.agent AND action!='login' AND state IN ('pending','allowed'); END;
