-- One-shot fictional fixture batches: redeploys never move dates or restore cancellations.
CREATE TABLE demo_seed_batches (
  key text PRIMARY KEY,
  anchor_date date NOT NULL DEFAULT CURRENT_DATE
);
