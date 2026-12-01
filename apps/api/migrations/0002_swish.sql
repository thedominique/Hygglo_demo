-- Fictional official MSS fixtures only. No certificates, keys, callback tokens or provider payloads.
CREATE TABLE swish_transactions (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('payment', 'payout')),
  amount_ore integer NOT NULL CHECK (amount_ore BETWEEN 1 AND 100000),
  scenario text NOT NULL CHECK (scenario IN ('success', 'error')),
  status text NOT NULL DEFAULT 'CREATING' CHECK (status IN ('CREATING','CREATED','PAID','DECLINED','ERROR','CANCELLED','UNKNOWN')),
  upstream_id text NOT NULL UNIQUE CHECK (upstream_id ~ '^[A-F0-9]{32}$'),
  payment_reference varchar(64),
  error_code varchar(40),
  error_message varchar(128),
  callback_received boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_refresh_at timestamptz
);
CREATE INDEX swish_transactions_created_at_idx ON swish_transactions (created_at);
