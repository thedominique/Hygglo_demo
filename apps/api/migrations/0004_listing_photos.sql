-- User-created demo listings have one immutable sanitized photo and an idempotency key.
CREATE TABLE listing_photos (
  listing_id uuid PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES demo_users(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  photo bytea NOT NULL CHECK (octet_length(photo) BETWEEN 1 AND 1048576),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_id)
);
CREATE INDEX listing_photos_user_idx ON listing_photos(user_id);
