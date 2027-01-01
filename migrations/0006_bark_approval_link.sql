-- Opt-in navigation only; legacy notification credentials and settings survive.
ALTER TABLE notification_channels ADD COLUMN link_origin TEXT
 CHECK(link_origin IS NULL OR (provider='bark' AND length(link_origin)<=270));
