-- Only a signed, newly created pending grant can trigger an automatic notice.
-- Provider credentials are not returned by the admin API. See docs/notifications.md.
CREATE TABLE notification_key (id INTEGER PRIMARY KEY CHECK(id=1), material TEXT NOT NULL);
CREATE TABLE notification_channels (
 provider TEXT PRIMARY KEY CHECK(provider IN('bark','telegram','pushplus','serverchan')),
 sealed TEXT, legacy INTEGER NOT NULL CHECK(legacy IN(0,1)),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)), rev INTEGER NOT NULL CHECK(rev>0)
);
CREATE TABLE notification_throttles (
 provider TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN('test','pending')),
 last_at INTEGER NOT NULL, PRIMARY KEY(provider,purpose)
);
