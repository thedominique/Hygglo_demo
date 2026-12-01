-- Private demo telemetry: a signed-in user saw a listing card in the Recommended sort.
-- Ids, times and algorithm labels only: no query text, filters, positions or devices.
-- One row per user/listing/UTC hour makes observer duplicates and network retries idempotent.
-- No triggers and no foreign keys to bookings, wallets or payments.
CREATE TABLE recommendation_impressions (
  user_id uuid NOT NULL REFERENCES demo_users(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  shown_hour timestamptz NOT NULL,
  shown_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ranking_source text NOT NULL CHECK (ranking_source IN ('none','history','collaborative','hybrid')),
  algorithm_version text NOT NULL CHECK (algorithm_version ~ '^[a-z0-9.-]{1,80}$'),
  PRIMARY KEY (user_id, listing_id, shown_hour),
  CHECK (shown_hour = date_trunc('hour', shown_hour AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
  CHECK (shown_at >= shown_hour AND shown_at < shown_hour + interval '1 hour')
);
CREATE INDEX recommendation_impressions_user_time_idx ON recommendation_impressions(user_id, shown_at);
