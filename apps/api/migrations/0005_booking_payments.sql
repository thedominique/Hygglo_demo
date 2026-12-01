-- Old confirmed/not_paid reservations stay unpaid. No funding is invented on upgrade.
ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_status_check;
ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_payment_status_check;
ALTER TABLE demo_bookings ALTER COLUMN status SET DEFAULT 'pending_payment';
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_status_check
  CHECK (status IN ('pending_payment','pending_approval','confirmed','declined','payment_failed','expired','cancelled'));
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_payment_status_check
  CHECK (payment_status IN ('not_paid','pending','paid','failed','unknown','credited'));
ALTER TABLE demo_bookings
  ADD COLUMN payment_environment text CHECK (payment_environment='mss'),
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN payment_request_id uuid UNIQUE,
  ADD COLUMN use_balance boolean NOT NULL DEFAULT false,
  ADD COLUMN wallet_applied_ore integer NOT NULL DEFAULT 0 CHECK (wallet_applied_ore>=0),
  ADD COLUMN swish_amount_ore integer NOT NULL DEFAULT 0 CHECK (swish_amount_ore BETWEEN 0 AND 100000),
  ADD COLUMN wallet_returned_ore integer NOT NULL DEFAULT 0 CHECK (wallet_returned_ore>=0),
  ADD COLUMN owner_credited_at timestamptz,
  ADD COLUMN hold_expires_at timestamptz,
  -- Set BEFORE external submission. A timeout/crash is not proof of non-payment.
  -- Uncertain started payments never expire or release their dates blindly.
  ADD COLUMN payment_started_at timestamptz,
  ADD COLUMN next_reconcile_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD CONSTRAINT demo_bookings_funding_check CHECK (payment_environment IS NULL OR
    (wallet_applied_ore+swish_amount_ore=total_price_sek*100 AND wallet_returned_ore<=total_price_sek*100)),
  ADD CONSTRAINT demo_bookings_funded_state_check CHECK (status<>'pending_approval' OR payment_status='paid'),
  ADD CONSTRAINT demo_bookings_confirmed_check CHECK (payment_environment IS NULL OR status<>'confirmed' OR
    (payment_status='paid' AND approved_at IS NOT NULL AND owner_credited_at IS NOT NULL)),
  ADD CONSTRAINT demo_bookings_swish_check CHECK (payment_request_id IS NULL OR swish_amount_ore>0);
DROP INDEX demo_bookings_dates_idx;
CREATE INDEX demo_bookings_dates_idx ON demo_bookings(listing_id,start_date,end_date)
  WHERE status IN ('confirmed','pending_payment','pending_approval');
CREATE INDEX demo_bookings_reconcile_idx ON demo_bookings(next_reconcile_at) WHERE status='pending_payment';
CREATE INDEX demo_bookings_expiry_idx ON demo_bookings(hold_expires_at)
  WHERE status IN ('pending_payment','pending_approval');

CREATE TABLE demo_notifications (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES demo_users(id),
  booking_id uuid NOT NULL REFERENCES demo_bookings(id),
  kind text NOT NULL CHECK (kind IN ('request_received','request_approved','request_declined','request_expired','booking_confirmed')),
  title text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  UNIQUE(booking_id,kind)
);
CREATE INDEX demo_notifications_user_idx ON demo_notifications(user_id,created_at DESC);
