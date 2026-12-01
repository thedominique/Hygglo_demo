CREATE TABLE categories (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 64),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80)
);

CREATE TABLE listings (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 2000),
  category_id smallint NOT NULL REFERENCES categories (id),
  city text NOT NULL CHECK (char_length(city) BETWEEN 1 AND 100),
  daily_price_sek integer NOT NULL CHECK (daily_price_sek > 0 AND daily_price_sek <= 1000000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX listings_category_id_idx ON listings (category_id);
