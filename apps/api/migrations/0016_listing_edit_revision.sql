-- Serialize owner edits and retain exact successful responses for safe network retries.
ALTER TABLE listings ADD COLUMN edit_revision integer NOT NULL DEFAULT 1 CHECK (edit_revision > 0);
CREATE TABLE listing_edit_requests (
  listing_id uuid NOT NULL REFERENCES listings(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, request_id)
);
