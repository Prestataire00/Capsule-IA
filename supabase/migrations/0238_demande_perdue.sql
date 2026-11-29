-- Demande perdue : le prospect ne donne pas suite (plus de réponse, budget
-- refusé, parti ailleurs). On le note sur la demande plutôt que de la
-- supprimer : elle sort du pipeline et des compteurs, reste consultable, et
-- peut être rouverte si le prospect revient.

ALTER TABLE app.prospects
  ADD COLUMN IF NOT EXISTS lost_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lost_reason TEXT
    CHECK (lost_reason IS NULL OR length(lost_reason) <= 500);

COMMENT ON COLUMN app.prospects.lost_at IS 'Demande perdue (sans suite) : sort du pipeline, rouvrable.';
COMMENT ON COLUMN app.prospects.lost_reason IS 'Pourquoi la demande est perdue (facultatif).';

ALTER TABLE app.prospect_events DROP CONSTRAINT IF EXISTS prospect_events_kind_check;
ALTER TABLE app.prospect_events ADD CONSTRAINT prospect_events_kind_check CHECK (kind IN (
  'document_verified', 'document_rejected', 'document_unverified',
  'demande_validated', 'demande_rejected', 'comment',
  'programme_depose', 'proposition_generee', 'proposition_acceptee',
  'demande_perdue', 'demande_rouverte'));
