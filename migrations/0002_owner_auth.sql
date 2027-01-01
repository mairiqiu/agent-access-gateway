-- Server-owned random keys are generated only by a successful admin login.
-- No username, chosen password, bootstrap or password verifier is registered.
CREATE TABLE server_keys (
 id INTEGER PRIMARY KEY CHECK(id=1),
 challenge_key TEXT NOT NULL,
 session_key TEXT NOT NULL,
 created INTEGER NOT NULL
);
CREATE TABLE owner_sessions (
 token_hash TEXT PRIMARY KEY,
 generation TEXT NOT NULL,
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
CREATE INDEX owner_session_exp ON owner_sessions(expires);
CREATE TABLE owner_attempts (
 bucket TEXT PRIMARY KEY,
 started INTEGER NOT NULL,
 count INTEGER NOT NULL
);
CREATE INDEX owner_attempt_exp ON owner_attempts(started);
