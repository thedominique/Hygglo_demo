-- Replacement is a new immutable request, never an edit of funded terms.
ALTER TABLE demo_bookings ADD COLUMN replaces_booking_id uuid UNIQUE REFERENCES demo_bookings(id),
  ADD CONSTRAINT demo_bookings_replacement_not_self CHECK (replaces_booking_id IS DISTINCT FROM id);

CREATE FUNCTION demo_booking_replacement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.replaces_booking_id IS DISTINCT FROM OLD.replaces_booking_id THEN
    RAISE EXCEPTION 'Booking replacement link is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_booking_replacement_immutable BEFORE UPDATE OF replaces_booking_id ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_replacement_immutable();
