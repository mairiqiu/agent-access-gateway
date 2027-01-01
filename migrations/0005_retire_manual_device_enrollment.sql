-- Keep the devices table, all credential-bearing identities (also disabled),
-- grants, pairing requests, sessions and audit. Remove only unredeemed
-- invitation placeholders, never a row referenced by a grant or a pairing.
DELETE FROM devices WHERE cred_hash IS NULL
 AND NOT EXISTS(SELECT 1 FROM grants WHERE grants.device=devices.id)
 AND NOT EXISTS(SELECT 1 FROM device_pairs WHERE device_pairs.device=devices.id AND state IN ('approved','registered'));
DROP INDEX legacy_enroll_expiration;
ALTER TABLE devices DROP COLUMN enroll_hash;
ALTER TABLE devices DROP COLUMN enroll_until;
