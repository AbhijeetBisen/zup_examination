-- SAMADHAN X Phase 5: Structured Proctoring Evidence Metadata

ALTER TABLE proctoring_incidents
  ADD COLUMN IF NOT EXISTS evidence_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
