-- Deferred QR is opt-in. Existing creation scenarios remain immutable and replayable.
ALTER TABLE demo_bookings
  ADD COLUMN payment_flow text NOT NULL DEFAULT 'direct' CHECK (payment_flow IN ('direct','qr')),
  ADD COLUMN payment_choice text CHECK (payment_choice IN ('success','error')),
  ADD COLUMN payment_challenge_hash text UNIQUE CHECK (payment_challenge_hash ~ '^[a-f0-9]{64}$'),
  ADD COLUMN payment_challenge_session_hash text CHECK (payment_challenge_session_hash ~ '^[a-f0-9]{64}$'),
  ADD COLUMN payment_challenge_expires_at timestamptz,
  ADD CONSTRAINT demo_booking_qr_choice CHECK (payment_choice IS NULL OR (payment_flow='qr' AND swish_amount_ore>0));

CREATE FUNCTION demo_booking_qr_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_flow IS DISTINCT FROM OLD.payment_flow THEN
    RAISE EXCEPTION 'Booking payment flow is immutable';
  END IF;
  IF OLD.payment_choice IS NOT NULL AND NEW.payment_choice IS DISTINCT FROM OLD.payment_choice THEN
    RAISE EXCEPTION 'Booking QR choice is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_booking_qr_immutable BEFORE UPDATE ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_qr_immutable();
