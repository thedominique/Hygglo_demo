-- Nullable dates preserve unrestricted availability for every existing listing.
ALTER TABLE listings
  ADD COLUMN available_from date,
  ADD COLUMN available_until date,
  ADD CONSTRAINT listings_availability_window_check CHECK (
    (available_from IS NULL AND available_until IS NULL)
    OR (available_from IS NOT NULL AND available_until IS NOT NULL
      AND isfinite(available_from) AND isfinite(available_until)
      AND available_until >= available_from
      AND available_until - available_from <= 365)
  );
-- Today/horizon validation belongs at the API write boundary, not a moving CHECK:
-- a valid window must remain valid in storage after its last available day.
