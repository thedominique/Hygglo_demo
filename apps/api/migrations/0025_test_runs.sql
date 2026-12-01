-- Public, bounded fixture-only reports. No process launch, logs, secrets or user records.
CREATE TABLE test_runs (
  id uuid PRIMARY KEY,
  seq integer NOT NULL CHECK (seq >= 0),
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'interrupted')),
  snapshot jsonb NOT NULL CHECK (octet_length(snapshot::text) <= 1048576)
);
CREATE INDEX test_runs_latest_idx ON test_runs (started_at DESC);
