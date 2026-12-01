-- Snapshot the MSS test outcome with the durable booking outbox. Older clients
-- and existing bookings keep the success scenario; this never changes payment status.
ALTER TABLE demo_bookings ADD COLUMN payment_scenario text NOT NULL DEFAULT 'success'
  CHECK (payment_scenario IN ('success','error'));

CREATE FUNCTION demo_booking_payment_scenario_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_scenario IS DISTINCT FROM OLD.payment_scenario THEN
    RAISE EXCEPTION 'Booking payment scenario snapshots are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_bookings_payment_scenario_immutable BEFORE UPDATE ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_payment_scenario_immutable();
