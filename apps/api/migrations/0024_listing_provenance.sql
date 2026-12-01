-- Public provenance, independent of money and of the private paid-attempt ledger.
-- Existing user descriptions cannot retrospectively be identified as AI or manual.
ALTER TABLE listings
  ADD COLUMN listing_source text NOT NULL DEFAULT 'user' CHECK (listing_source IN ('mock','user')),
  ADD COLUMN description_origin text NOT NULL DEFAULT 'unknown' CHECK (description_origin IN ('manual','ai','ai_edited','unknown')),
  ADD COLUMN description_edited boolean NOT NULL DEFAULT false;

-- Exact bounded fixture ids only: never classify arbitrary rows by their owner account.
UPDATE listings SET listing_source='mock'
WHERE id IN (
  SELECT ('7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a'||lpad(n::text,4,'0'))::uuid FROM generate_series(1,42) n
  UNION ALL
  SELECT ('5e0d0000-0c1e-4a57-9a6e-'||lpad(n::text,12,'0'))::uuid FROM generate_series(1,100) n
);

-- Opaque receipts also work for existing cached drafts without another provider call.
ALTER TABLE listing_ai_attempts ADD COLUMN suggestion_receipt uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX listing_ai_attempts_receipt_idx ON listing_ai_attempts(suggestion_receipt);
