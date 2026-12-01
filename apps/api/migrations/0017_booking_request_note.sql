-- Private request snapshot: existing bookings deliberately have no note.
ALTER TABLE demo_bookings ADD COLUMN note text
  CONSTRAINT demo_bookings_note_length CHECK (char_length(note) <= 1000);

CREATE FUNCTION demo_booking_note_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.note IS DISTINCT FROM OLD.note THEN
    RAISE EXCEPTION 'Booking request note is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER demo_booking_note_immutable
  BEFORE UPDATE OF note ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_note_immutable();
