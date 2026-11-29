BEGIN;
SELECT plan(3);

-- Deux stagiaires dans un même dossier de groupe, une séance passée : l'une
-- présente (en retard), l'autre absent ; chacun a son taux.
INSERT INTO app.organizations (id, name, slug, contact_email)
VALUES ('00000000-0000-0000-0000-0000000237a1', 'Org 0237', 'org-0237', 'o237@test.fr');
INSERT INTO app.formations (id, organization_id, code, title, slug, default_duration_hours) VALUES
  ('00000000-0000-0000-0000-0000000237c1', '00000000-0000-0000-0000-0000000237a1', 'F-237', 'F 237', 'f-237', 3.5);
INSERT INTO app.learners (id, organization_id, first_name, last_name) VALUES
  ('00000000-0000-0000-0000-0000000237b1', '00000000-0000-0000-0000-0000000237a1', 'Léa', 'Titulaire'),
  ('00000000-0000-0000-0000-0000000237b2', '00000000-0000-0000-0000-0000000237a1', 'Paul', 'Membre');
INSERT INTO app.dossiers (id, organization_id, reference, learner_id, formation_id, formation_snapshot, modality, start_date, end_date, total_hours) VALUES
  ('00000000-0000-0000-0000-0000000237d1', '00000000-0000-0000-0000-0000000237a1', 'DOS-237', '00000000-0000-0000-0000-0000000237b1', '00000000-0000-0000-0000-0000000237c1', '{}', 'presentiel', '2026-10-09', '2026-10-09', 3.5);
INSERT INTO app.sessions (id, organization_id, formation_id, dossier_id, title, starts_at, ends_at, modality, status) VALUES
  ('00000000-0000-0000-0000-000000023701', '00000000-0000-0000-0000-0000000237a1', '00000000-0000-0000-0000-0000000237c1', '00000000-0000-0000-0000-0000000237d1', 'Séance 237', '2026-10-09 11:30+00', '2026-10-09 15:00+00', 'presentiel', 'done');
INSERT INTO app.attendance_sheets (organization_id, session_id, half_day)
VALUES ('00000000-0000-0000-0000-0000000237a1', '00000000-0000-0000-0000-000000023701', 'afternoon')
ON CONFLICT (session_id, half_day) DO NOTHING;
INSERT INTO app.attendance_signatures (organization_id, attendance_sheet_id, participant_kind, learner_id, status, late_arrival_time)
SELECT '00000000-0000-0000-0000-0000000237a1', sh.id, 'learner', '00000000-0000-0000-0000-0000000237b1', 'late', '13:50'
FROM app.attendance_sheets sh WHERE sh.session_id = '00000000-0000-0000-0000-000000023701';

SELECT ok((SELECT heures_dispensees FROM app.assiduite_apprenant('00000000-0000-0000-0000-0000000237d1', '00000000-0000-0000-0000-0000000237b1')) > 0, 'des heures dispensées');
SELECT is((SELECT taux FROM app.assiduite_apprenant('00000000-0000-0000-0000-0000000237d1', '00000000-0000-0000-0000-0000000237b1')), 100.00::numeric, 'présente en retard : 100 %');
SELECT is((SELECT taux FROM app.assiduite_apprenant('00000000-0000-0000-0000-0000000237d1', '00000000-0000-0000-0000-0000000237b2')), 0.00::numeric, 'absent, sans signature : 0 %');

SELECT * FROM finish();
ROLLBACK;
