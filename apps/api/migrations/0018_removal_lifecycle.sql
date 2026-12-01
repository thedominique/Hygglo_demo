-- Tombstones preserve booking, wallet and audit references. Never restore on seed.
ALTER TABLE demo_users ADD COLUMN deleted_at timestamptz;
ALTER TABLE listings ADD COLUMN removed_at timestamptz;
CREATE INDEX listings_visible_owner_idx ON listings(owner_id,id) WHERE removed_at IS NULL;
