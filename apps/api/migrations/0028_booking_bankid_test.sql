-- Optional TEST identity gate. No raw personal number, name, signature or provider completion data.
ALTER TABLE demo_bookings
  ADD COLUMN payment_identity text NOT NULL DEFAULT 'none' CHECK (payment_identity IN ('none','bankid-test')),
  ADD COLUMN payment_identity_expected_digest text CHECK (payment_identity_expected_digest ~ '^[a-f0-9]{64}$'),
  ADD COLUMN payment_identity_used_at timestamptz,
  ADD COLUMN payment_identity_order_id uuid,
  ADD CONSTRAINT booking_identity_mode CHECK (payment_identity='none' OR
    (payment_flow='qr' AND NOT use_balance AND wallet_applied_ore=0 AND swish_amount_ore>0 AND payment_identity_expected_digest IS NOT NULL));
CREATE TABLE demo_booking_bankid_orders (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES demo_bookings(id),
  challenge_hash text NOT NULL UNIQUE CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
  renter_id uuid NOT NULL REFERENCES demo_users(id),
  session_hash text NOT NULL,
  browser_hash text NOT NULL CHECK (browser_hash ~ '^[a-f0-9]{64}$'),
  return_nonce_hash text NOT NULL UNIQUE CHECK (return_nonce_hash ~ '^[a-f0-9]{64}$'),
  client_ip text NOT NULL,
  status text NOT NULL CHECK (status IN ('starting','pending','verified','failed','cancelled','expired','unknown')),
  hint text CHECK (hint IN ('open_app','confirm_in_app','retry_status','identity_mismatch','device_mismatch')),
  order_ref uuid UNIQUE,
  expires_at timestamptz NOT NULL,
  next_collect_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  collect_generation integer NOT NULL DEFAULT 0,
  collect_inflight_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE demo_bookings ADD CONSTRAINT booking_identity_order_fk FOREIGN KEY (payment_identity_order_id) REFERENCES demo_booking_bankid_orders(id);
ALTER TABLE demo_bookings ADD CONSTRAINT booking_identity_proof CHECK
  ((payment_identity_used_at IS NULL) = (payment_identity_order_id IS NULL));

CREATE FUNCTION demo_booking_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_identity IS DISTINCT FROM OLD.payment_identity OR
     NEW.payment_identity_expected_digest IS DISTINCT FROM OLD.payment_identity_expected_digest THEN
    RAISE EXCEPTION 'Booking test identity snapshot is immutable';
  END IF;
  IF OLD.payment_identity_used_at IS NOT NULL AND
     (NEW.payment_identity_used_at IS DISTINCT FROM OLD.payment_identity_used_at OR
      NEW.payment_identity_order_id IS DISTINCT FROM OLD.payment_identity_order_id) THEN
    RAISE EXCEPTION 'Accepted test identity proof is immutable';
  END IF;
  IF OLD.payment_identity_used_at IS NULL AND NEW.payment_identity_used_at IS NOT NULL THEN
    IF OLD.payment_identity<>'bankid-test' OR OLD.payment_choice IS NOT NULL OR NEW.payment_choice IS NULL OR
       OLD.status<>'pending_payment' OR NOT EXISTS (
      SELECT 1 FROM demo_booking_bankid_orders o WHERE o.id=NEW.payment_identity_order_id AND o.booking_id=NEW.id
        AND o.challenge_hash=NEW.payment_challenge_hash AND o.renter_id=NEW.renter_id
        AND o.session_hash=NEW.payment_challenge_session_hash AND o.status='verified'
        AND o.expires_at>clock_timestamp() AND NEW.payment_challenge_expires_at>clock_timestamp()
        AND NEW.hold_expires_at>clock_timestamp()) THEN
      RAISE EXCEPTION 'Test identity proof must be accepted with its live verified payment choice';
    END IF;
  END IF;
  IF NEW.payment_identity='bankid-test' AND NEW.payment_choice IS NOT NULL AND NEW.payment_identity_used_at IS NULL THEN
    RAISE EXCEPTION 'Test identity payment choice requires accepted proof';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_booking_identity_immutable BEFORE UPDATE ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_identity_immutable();
