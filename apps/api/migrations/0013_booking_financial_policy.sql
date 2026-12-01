-- Versioned fictional accounting policy. Existing financial history is unchanged.
ALTER TABLE demo_bookings
  ADD COLUMN financial_policy_version text NOT NULL DEFAULT 'legacy-v1'
    CHECK (financial_policy_version IN ('legacy-v1','original-source-v1')),
  ADD COLUMN refund_preference text NOT NULL DEFAULT 'wallet' CHECK (refund_preference IN ('original','wallet')),
  ADD COLUMN original_refund_ore integer NOT NULL DEFAULT 0 CHECK (original_refund_ore>=0 AND original_refund_ore<=swish_amount_ore),
  ADD COLUMN completed_at timestamptz,
  ADD CONSTRAINT demo_bookings_return_total_check CHECK (wallet_returned_ore+original_refund_ore<=total_price_sek*100);

ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_confirmed_check;
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_confirmed_check CHECK (
  payment_environment IS NULL OR status<>'confirmed' OR
  (payment_status='paid' AND approved_at IS NOT NULL AND
    (financial_policy_version='original-source-v1' OR owner_credited_at IS NOT NULL)));
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_completion_check CHECK (completed_at IS NULL OR
  (financial_policy_version='original-source-v1' AND status='confirmed' AND payment_status='paid' AND owner_credited_at IS NOT NULL));
ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_payment_status_check;
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_payment_status_check
  CHECK (payment_status IN ('not_paid','pending','paid','failed','unknown','credited','refunded'));

CREATE FUNCTION demo_booking_financial_policy_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.financial_policy_version,NEW.refund_preference) IS DISTINCT FROM (OLD.financial_policy_version,OLD.refund_preference) THEN
    RAISE EXCEPTION 'Booking financial policy snapshots are immutable';
  END IF;
  IF OLD.original_refund_ore>0 AND NEW.original_refund_ore IS DISTINCT FROM OLD.original_refund_ore THEN
    RAISE EXCEPTION 'Simulated original-source refund records are immutable';
  END IF;
  IF OLD.completed_at IS NOT NULL AND (NEW.completed_at,NEW.owner_credited_at) IS DISTINCT FROM (OLD.completed_at,OLD.owner_credited_at) THEN
    RAISE EXCEPTION 'Completed rental earnings records are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER demo_bookings_financial_policy_immutable BEFORE UPDATE ON demo_bookings
  FOR EACH ROW EXECUTE FUNCTION demo_booking_financial_policy_immutable();

-- Legacy approval allocates immediately; new policy allocates only on explicit completion.
CREATE OR REPLACE FUNCTION demo_booking_commission_validate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Booking commission allocations are immutable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM demo_bookings b WHERE b.id=NEW.booking_id
    AND b.pricing_policy='owner20-v1' AND b.payment_status='paid'
    AND ((b.financial_policy_version='legacy-v1' AND b.status='pending_approval') OR
      (b.financial_policy_version='original-source-v1' AND b.status='confirmed' AND b.owner_credited_at IS NULL))
    AND NEW.gross_ore=b.total_price_sek*100 AND NEW.amount_ore=b.owner_service_fee_ore) THEN
    RAISE EXCEPTION 'Commission allocation must match the funded booking pricing snapshot and release policy';
  END IF;
  RETURN NEW;
END;
$$;
