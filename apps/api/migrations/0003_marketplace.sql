CREATE TABLE demo_users (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE listings ADD COLUMN owner_id uuid REFERENCES demo_users(id);
CREATE TABLE demo_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES demo_users(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX demo_sessions_expiry_idx ON demo_sessions(expires_at);
CREATE TABLE demo_bookings (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL,
  listing_id uuid NOT NULL REFERENCES listings(id),
  renter_id uuid NOT NULL REFERENCES demo_users(id),
  owner_id uuid NOT NULL REFERENCES demo_users(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 30),
  daily_price_sek integer NOT NULL CHECK (daily_price_sek > 0),
  total_price_sek integer NOT NULL CHECK (total_price_sek = days * daily_price_sek),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  payment_status text NOT NULL DEFAULT 'not_paid' CHECK (payment_status = 'not_paid'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(renter_id,request_id),
  CHECK (end_date >= start_date AND end_date - start_date + 1 = days),
  CHECK (renter_id <> owner_id)
);
CREATE INDEX demo_bookings_dates_idx ON demo_bookings(listing_id,start_date,end_date) WHERE status = 'confirmed';
CREATE TABLE demo_favorites (
  user_id uuid NOT NULL REFERENCES demo_users(id),
  listing_id uuid NOT NULL REFERENCES listings(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,listing_id)
);
CREATE TABLE demo_conversations (
  id uuid PRIMARY KEY,
  listing_id uuid NOT NULL REFERENCES listings(id),
  renter_id uuid NOT NULL REFERENCES demo_users(id),
  owner_id uuid NOT NULL REFERENCES demo_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(renter_id,listing_id),
  CHECK (renter_id <> owner_id)
);
CREATE TABLE demo_messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES demo_conversations(id),
  sender_id uuid NOT NULL REFERENCES demo_users(id),
  request_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(sender_id,request_id)
);
CREATE INDEX demo_messages_conversation_idx ON demo_messages(conversation_id,created_at);
