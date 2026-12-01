-- Privacy-minimized, bounded search observations. No raw query, IP, user agent or device ID.
CREATE TABLE demo_demand_searches (
  user_id uuid NOT NULL REFERENCES demo_users(id),
  intent_id text NOT NULL CHECK (char_length(intent_id) BETWEEN 1 AND 64),
  city text NOT NULL CHECK (char_length(city) <= 80),
  day date NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')::date,
  source text NOT NULL CHECK (source IN ('traditional','ai-search')),
  outcome text NOT NULL CHECK (outcome IN ('missing','matches','date_unavailable','filter_mismatch','unclassified')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(user_id,intent_id,city,day)
);
CREATE INDEX demo_demand_searches_window_idx ON demo_demand_searches(created_at);
ALTER TABLE demo_rental_requests ADD COLUMN search_source text CHECK (search_source IN ('traditional','ai-search'));
