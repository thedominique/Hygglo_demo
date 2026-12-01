-- First photo and publish idempotency remain in listing_photos for compatibility.
-- Additional photos are ordered 1..4; the public first photo is index 0.
CREATE TABLE listing_gallery_photos (
  listing_id uuid NOT NULL REFERENCES listing_photos(listing_id) ON DELETE CASCADE,
  photo_index smallint NOT NULL CHECK (photo_index BETWEEN 1 AND 4),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  photo bytea NOT NULL CHECK (octet_length(photo) BETWEEN 1 AND 1048576),
  PRIMARY KEY (listing_id, photo_index)
);
