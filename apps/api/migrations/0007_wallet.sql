-- Fictional demo credits only. No starting balance or production-money account.
CREATE TABLE demo_wallets (
  user_id uuid PRIMARY KEY REFERENCES demo_users(id),
  balance_ore bigint NOT NULL DEFAULT 0 CHECK (balance_ore BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE demo_wallet_entries (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES demo_wallets(user_id),
  amount_ore bigint NOT NULL CHECK (amount_ore <> 0 AND amount_ore BETWEEN -9007199254740991 AND 9007199254740991),
  operation_key text NOT NULL UNIQUE CHECK (char_length(operation_key) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 80),
  booking_id uuid REFERENCES demo_bookings(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX demo_wallet_entries_user_idx ON demo_wallet_entries(user_id,created_at DESC,id);
CREATE FUNCTION demo_wallet_entry_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Wallet journal entries are immutable';
END;
$$;
CREATE TRIGGER demo_wallet_entries_immutable BEFORE UPDATE OR DELETE ON demo_wallet_entries
  FOR EACH ROW EXECUTE FUNCTION demo_wallet_entry_immutable();
CREATE TABLE demo_wallet_payouts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES demo_wallets(user_id),
  request_id uuid NOT NULL,
  amount_ore integer NOT NULL CHECK (amount_ore BETWEEN 1 AND 100000),
  swish_id uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'CREATING' CHECK (status IN ('CREATING','CREATED','PAID','DECLINED','ERROR','CANCELLED','UNKNOWN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,request_id)
);
CREATE INDEX demo_wallet_payouts_pending_idx ON demo_wallet_payouts(updated_at) WHERE status IN ('CREATING','CREATED','UNKNOWN');
