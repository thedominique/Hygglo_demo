/** Shared completed-rental qualification. Alias is fixed server code, never user input.
 * Reads payment/credit evidence without reconciling bookings or touching financial rows.
 */
export function completedRentalSql(alias = "b"): string {
  return `${alias}.renter_id<>${alias}.owner_id AND ${alias}.status='confirmed' AND ${alias}.payment_status IN ('paid','credited')
    AND ${alias}.end_date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND (${alias}.end_date<(transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date
      OR (${alias}.financial_policy_version='original-source-v1' AND ${alias}.owner_credited_at IS NOT NULL))`;
}

/** Popularity and history are ONE signal: neutral 50, increasing smoothly toward 100.
 * This is a rental-history score, not a safety or item-quality assessment.
 */
export function rentalHistoryScoreSql(count: string): string {
  return `(50.0+50.0*(${count})/((${count})+5.0))`;
}
