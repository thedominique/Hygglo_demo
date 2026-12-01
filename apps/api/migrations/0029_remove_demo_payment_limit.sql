-- Remove the self-imposed 1,000 SEK payment cap. Integer columns themselves
-- retain the PostgreSQL 2,147,483,647 öre technical bound, below Swish's
-- documented 999,999,999,999.99 SEK amount maximum. Wallet payout policy is unchanged.
ALTER TABLE swish_transactions DROP CONSTRAINT swish_transactions_amount_ore_check;
ALTER TABLE swish_transactions ADD CONSTRAINT swish_transactions_amount_ore_check
  CHECK (amount_ore > 0);

ALTER TABLE demo_bookings DROP CONSTRAINT demo_bookings_swish_amount_ore_check;
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_swish_amount_ore_check
  CHECK (swish_amount_ore >= 0);
-- The existing funding check multiplies whole SEK by 100 in integer arithmetic.
-- Constrain funded totals before that expression can overflow; preserve legacy unpaid rows.
ALTER TABLE demo_bookings ADD CONSTRAINT demo_bookings_amount_storage_check
  CHECK (payment_environment IS NULL OR total_price_sek BETWEEN 1 AND 21474836);
