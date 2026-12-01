-- Private coarse preference only; no coordinates or location history.
CREATE TABLE demo_profile_locations (
  user_id uuid PRIMARY KEY REFERENCES demo_users(id) ON DELETE CASCADE,
  manual_city text CHECK (char_length(manual_city) BETWEEN 1 AND 80),
  device_city text CHECK (char_length(device_city) BETWEEN 1 AND 80),
  updated_at timestamptz NOT NULL DEFAULT now()
);
