-- Pending requests compete; only confirmed rentals reserve inclusive calendar dates.
-- Existing rows, policy snapshots and financial history are not rewritten.
-- Extensions are database-scoped: never put this shared dependency inside a
-- transient schema whose cleanup could cascade into another schema's constraint.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_confirmed_dates_excl
  EXCLUDE USING gist (listing_id WITH =, daterange(start_date,end_date,'[]') WITH &&)
  WHERE (status='confirmed');
DROP INDEX demo_bookings_dates_idx;
CREATE INDEX demo_bookings_dates_idx ON demo_bookings(listing_id,start_date,end_date)
  WHERE status='confirmed';
