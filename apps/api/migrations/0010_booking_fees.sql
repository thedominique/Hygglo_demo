-- Demo owner commission only. Existing bookings, including pending requests, retain zero fees.
ALTER TABLE demo_bookings
  ADD COLUMN pricing_policy text NOT NULL DEFAULT 'legacy-no-fee'
    CHECK (pricing_policy IN ('legacy-no-fee','owner20-v1')),
  ADD COLUMN owner_service_fee_ore integer NOT NULL DEFAULT 0 CHECK (owner_service_fee_ore>=0),
  ADD CONSTRAINT demo_bookings_pricing_check CHECK (
    (pricing_policy='legacy-no-fee' AND owner_service_fee_ore=0) OR
    (pricing_policy='owner20-v1' AND owner_service_fee_ore=round(total_price_sek::numeric*100*0.20)));

-- The existing total is the rental subtotal AND gross charge: renter booking fee is explicitly zero.
CREATE FUNCTION demo_booking_pricing_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.total_price_sek,NEW.pricing_policy,NEW.owner_service_fee_ore)
    IS DISTINCT FROM (OLD.total_price_sek,OLD.pricing_policy,OLD.owner_service_fee_ore) THEN
    RAISE EXCEPTION 'Booking pricing snapshots are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_bookings_pricing_immutable BEFORE UPDATE ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_pricing_immutable();

-- Accounting allocation only: not a real-money platform wallet or a payout instruction.
-- One allocation per approved booking; gross = owner wallet credit + platform fee.
CREATE TABLE demo_booking_commissions (
  booking_id uuid PRIMARY KEY REFERENCES demo_bookings(id),
  gross_ore integer NOT NULL CHECK (gross_ore>0),
  owner_net_ore integer NOT NULL CHECK (owner_net_ore>=0),
  amount_ore integer NOT NULL CHECK (amount_ore>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (gross_ore=owner_net_ore+amount_ore)
);
CREATE FUNCTION demo_booking_commission_validate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Booking commission allocations are immutable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM demo_bookings b WHERE b.id=NEW.booking_id
    AND b.pricing_policy='owner20-v1' AND b.payment_status='paid' AND b.status='pending_approval'
    AND NEW.gross_ore=b.total_price_sek*100 AND NEW.amount_ore=b.owner_service_fee_ore) THEN
    RAISE EXCEPTION 'Commission allocation must match the funded booking pricing snapshot';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_booking_commissions_validate BEFORE INSERT OR UPDATE OR DELETE ON demo_booking_commissions
  FOR EACH ROW EXECUTE FUNCTION demo_booking_commission_validate();
