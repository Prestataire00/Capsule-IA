-- Assiduité d'un apprenant précis dans un dossier (29/11/2026) : un dossier
-- de groupe réunit plusieurs stagiaires, chacun reçoit désormais sa propre
-- attestation de fin, avec son propre taux. Même règle que
-- recompute_dossier_hours (0231) : un retard ne retire rien, un départ
-- anticipé et une absence se déduisent. Seules comptent les séances déjà
-- tenues où il est attendu (un groupe n'attend que les siens).

CREATE OR REPLACE FUNCTION app.assiduite_apprenant(p_dossier_id UUID, p_learner_id UUID)
RETURNS TABLE (heures_dispensees NUMERIC, heures_suivies NUMERIC, taux NUMERIC)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public
AS $$
DECLARE
  v_aband DATE;
BEGIN
  SELECT abandoned_at INTO v_aband FROM app.dossiers WHERE id = p_dossier_id;

  RETURN QUERY
  WITH seances AS (
    SELECT DISTINCT s.id
    FROM app.sessions s
    LEFT JOIN app.session_dossiers sd ON sd.session_id = s.id AND sd.dossier_id = p_dossier_id
    WHERE (s.dossier_id = p_dossier_id OR sd.dossier_id IS NOT NULL)
      AND s.status <> 'cancelled'
      AND (s.status = 'done' OR s.ends_at < now())
      AND (v_aband IS NULL OR s.starts_at::date <= v_aband)
      -- Attendu à la séance : inscrit parmi ses participants, ou séance sans
      -- liste nominative (on ne peut alors exclure personne).
      AND (
        EXISTS (SELECT 1 FROM app.session_participants sp
                 WHERE sp.session_id = s.id AND sp.participant_kind = 'learner'
                   AND sp.learner_id = p_learner_id AND sp.source::text <> 'manual_remove')
        OR NOT EXISTS (SELECT 1 FROM app.session_participants sp
                        WHERE sp.session_id = s.id AND sp.participant_kind = 'learner')
      )
  ),
  feuilles AS (
    SELECT w.window_start, w.window_end, sig.status, sig.early_departure_time, sig.evidence_source, sig.evidence_payload,
           (w.window_start AT TIME ZONE 'Europe/Paris')::date AS jour
    FROM seances se
    JOIN app.attendance_sheets sh ON sh.session_id = se.id
    CROSS JOIN LATERAL app.attendance_sheet_window(sh.id) w
    LEFT JOIN app.attendance_signatures sig
      ON sig.attendance_sheet_id = sh.id AND sig.participant_kind = 'learner' AND sig.learner_id = p_learner_id
  ),
  heures AS (
    SELECT EXTRACT(EPOCH FROM (f.window_end - f.window_start)) / 3600.0 AS dispensee,
      CASE WHEN f.status IN ('present', 'late', 'remote') THEN
        GREATEST(0, EXTRACT(EPOCH FROM (
          LEAST(f.window_end,
                COALESCE((f.jour + f.early_departure_time) AT TIME ZONE 'Europe/Paris',
                         CASE WHEN f.evidence_source IN ('zoom_csv', 'zoom_api') THEN (f.evidence_payload ->> 'leaveTime')::timestamptz END,
                         f.window_end))
          - f.window_start
        )) / 3600.0)
      ELSE 0 END AS suivie
    FROM feuilles f
  )
  SELECT round(COALESCE(sum(dispensee), 0), 2),
         round(COALESCE(sum(suivie), 0), 2),
         CASE WHEN COALESCE(sum(dispensee), 0) > 0 THEN LEAST(100, round(sum(suivie) / sum(dispensee) * 100, 2)) ELSE 100 END
  FROM heures;
END $$;

REVOKE ALL ON FUNCTION app.assiduite_apprenant(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.assiduite_apprenant(UUID, UUID) TO service_role;
