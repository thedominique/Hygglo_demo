-- Independent of demo wallets and seed data. Reservations are never refunded/deleted.
CREATE TABLE listing_ai_budget_lock (
  id integer PRIMARY KEY CHECK (id = 1)
);
INSERT INTO listing_ai_budget_lock(id) VALUES (1);

-- Append-only paid-attempt ledger; no photos, raw titles, keys or provider errors.
-- Deliberately no cascading user FK: deleting an account must not restore allowance.
CREATE TABLE listing_ai_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  suggestion jsonb
);
CREATE INDEX listing_ai_attempts_user_input_idx ON listing_ai_attempts(user_id,input_hash,reserved_at DESC);
CREATE INDEX listing_ai_attempts_reserved_idx ON listing_ai_attempts(reserved_at);
