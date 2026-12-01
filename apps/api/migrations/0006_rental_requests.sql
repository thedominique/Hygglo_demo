CREATE TABLE demo_rental_requests (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES demo_users(id),
  request_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 2000),
  city text NOT NULL CHECK (char_length(city) BETWEEN 2 AND 100),
  category text CHECK (char_length(category) BETWEEN 1 AND 64),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date AND end_date - start_date < 30),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_id,request_id)
);
CREATE INDEX demo_rental_requests_browse_idx ON demo_rental_requests(created_at DESC);
CREATE TABLE demo_rental_threads (
  id uuid PRIMARY KEY,
  rental_request_id uuid NOT NULL REFERENCES demo_rental_requests(id),
  responder_id uuid NOT NULL REFERENCES demo_users(id),
  owner_seen bigint NOT NULL DEFAULT 0,
  responder_seen bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(rental_request_id,responder_id)
);
CREATE TABLE demo_rental_replies (
  id uuid PRIMARY KEY,
  seq bigserial UNIQUE NOT NULL,
  thread_id uuid NOT NULL REFERENCES demo_rental_threads(id),
  sender_id uuid NOT NULL REFERENCES demo_users(id),
  request_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  listing_id uuid REFERENCES listings(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(sender_id,request_id)
);
CREATE INDEX demo_rental_replies_thread_idx ON demo_rental_replies(thread_id,seq);
CREATE INDEX demo_rental_threads_responder_idx ON demo_rental_threads(responder_id);
