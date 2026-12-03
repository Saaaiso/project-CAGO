-- Synthetic development fixtures only. The user has no password and cannot
-- authenticate unless a development OIDC provider issues the matching subject.
-- The Kyrgyzstan / Chuy / Sokuluk labels are for a demo scenario; all boundary
-- polygons and parcel shapes below are approximate synthetic fixtures, not cadastral data.
BEGIN;

INSERT INTO org.admin_unit
    (id, parent_id, level, code, name, path, geom, country_code)
VALUES
    ('00000000-0000-7000-8000-000000000001', NULL, 0, 'KG',
     '{"ru":"Кыргызстан (демо-набор)","ky":"Кыргызстан (демо топтому)"}',
     'u_00000000000070008000000000000001',
     ST_Multi(ST_GeomFromText(
         'POLYGON((69.2 39.1, 80.3 39.1, 80.3 43.3, 69.2 43.3, 69.2 39.1))', 4326
     )), 'KG'),
    ('00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001',
     1, 'CHUY-DEMO', '{"ru":"Чуйская область (демо)","ky":"Чүй облусу (демо)"}',
     'u_00000000000070008000000000000001.u_00000000000070008000000000000002',
     ST_Multi(ST_GeomFromText(
         'POLYGON((73.4 41.8, 77.0 41.8, 77.0 43.3, 73.4 43.3, 73.4 41.8))', 4326
     )), 'KG'),
    ('00000000-0000-7000-8000-000000000003', '00000000-0000-7000-8000-000000000002',
     2, 'SOKULUK-DEMO', '{"ru":"Сокулукский район (условные границы)","ky":"Сокулук району (шарттуу чек аралар)"}',
     'u_00000000000070008000000000000001.u_00000000000070008000000000000002.u_00000000000070008000000000000003',
     ST_Multi(ST_GeomFromText(
         'POLYGON((73.9 42.55, 74.85 42.55, 74.85 43.05, 73.9 43.05, 73.9 42.55))', 4326
     )), 'KG'),
    ('00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000003',
     3, 'A42', '{"ru":"Демо-айыл окмоту A42","ky":"A42 демо айыл өкмөтү"}',
     'u_00000000000070008000000000000001.u_00000000000070008000000000000002.u_00000000000070008000000000000003.u_00000000000070008000000000000004',
     ST_Multi(ST_GeomFromText(
         'POLYGON((74.35 42.68, 74.7 42.68, 74.7 42.98, 74.35 42.98, 74.35 42.68))', 4326
     )), 'KG')
ON CONFLICT (id) DO UPDATE SET
    parent_id = EXCLUDED.parent_id,
    level = EXCLUDED.level,
    code = EXCLUDED.code,
    name = EXCLUDED.name,
    path = EXCLUDED.path,
    geom = EXCLUDED.geom,
    country_code = EXCLUDED.country_code,
    is_deleted = false;

INSERT INTO org.organization (id, admin_unit_id, type, name)
VALUES (
    '00000000-0000-7000-8000-000000000101',
    '00000000-0000-7000-8000-000000000003',
    'district_office',
    '{"ru":"Демо-администрация Сокулукского района","ky":"Сокулук районунун демо администрациясы"}'
)
ON CONFLICT (id) DO UPDATE SET
    admin_unit_id = EXCLUDED.admin_unit_id,
    type = EXCLUDED.type,
    name = EXCLUDED.name,
    is_deleted = false;

INSERT INTO ref.land_category (id, code, name)
VALUES (1, 'arable', '{"ru":"Пашня","ky":"Айдоо жер"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO ref.right_type (id, code, name)
VALUES (1, 'ownership', '{"ru":"Собственность"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO ref.crop (id, code, name)
VALUES (1, 'wheat', '{"ru":"Пшеница"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO ref.livestock_type (id, code, name, sheep_unit_factor)
VALUES (1, 'sheep', '{"ru":"Овца"}', 1.00)
ON CONFLICT (id) DO NOTHING;

INSERT INTO ref.doc_type (id, code, name)
VALUES (1, 'ownership_document', '{"ru":"Документ о праве"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO iam.role (id, code, name)
VALUES
    (10, 'system_admin', '{"ru":"Системный администратор"}'),
    (20, 'aiyl_specialist', '{"ru":"Специалист айыл окмоту"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO iam."user" (
    id, organization_id, login, email, full_name, external_subject
)
VALUES (
    '00000000-0000-7000-8000-000000000201',
    '00000000-0000-7000-8000-000000000101',
    'dev.specialist',
    'dev.specialist@example.test',
    'Тестовый специалист',
    'dev-oidc-subject-001'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO iam."user" (
    id, organization_id, login, email, full_name, external_subject
)
VALUES (
    '00000000-0000-7000-8000-000000000202',
    NULL,
    'dev.admin',
    'dev.admin@example.test',
    'Тестовый системный администратор',
    'dev-oidc-subject-002'
)
ON CONFLICT (id) DO NOTHING;

DELETE FROM iam.user_role_scope
WHERE user_id = '00000000-0000-7000-8000-000000000201'
  AND role_id = 20
  AND admin_unit_id = '00000000-0000-7000-8000-000000000004';

INSERT INTO iam.user_role_scope (user_id, role_id, admin_unit_id)
VALUES (
    '00000000-0000-7000-8000-000000000201',
    20,
    '00000000-0000-7000-8000-000000000003'
)
ON CONFLICT (user_id, role_id, admin_unit_id) DO NOTHING;

INSERT INTO iam.user_role_scope (user_id, role_id, admin_unit_id)
VALUES (
    '00000000-0000-7000-8000-000000000202',
    10,
    '00000000-0000-7000-8000-000000000001'
)
ON CONFLICT (user_id, role_id, admin_unit_id) DO NOTHING;

INSERT INTO land.subject (id, type, full_name)
VALUES (
    '00000000-0000-7000-8000-000000000301',
    'community',
    'Тестовое сообщество'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO land.parcel (
    id, cadastral_number, admin_unit_id, category_id, geom, area_ha, attrs, created_by,
    status, is_deleted
)
VALUES (
    '00000000-0000-7000-8000-000000000401',
    'DEV-A42-0001',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.50 42.80, 74.51 42.80, 74.51 42.81, 74.50 42.81, 74.50 42.80))',
        4326
    )),
    90.00,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
),
(
    '00000000-0000-7000-8000-000000000402',
    'DEMO-SOK-0002',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.515 42.802, 74.520 42.802, 74.520 42.807, 74.515 42.807, 74.515 42.802))',
        4326
    )),
    0,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
),
(
    '00000000-0000-7000-8000-000000000403',
    'DEMO-SOK-0003',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.525 42.802, 74.530 42.802, 74.530 42.807, 74.525 42.807, 74.525 42.802))',
        4326
    )),
    0,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
),
(
    '00000000-0000-7000-8000-000000000404',
    'DEMO-SOK-0004',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.515 42.815, 74.520 42.815, 74.520 42.820, 74.515 42.820, 74.515 42.815))',
        4326
    )),
    0,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
),
(
    '00000000-0000-7000-8000-000000000405',
    'DEMO-SOK-0005',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.525 42.815, 74.530 42.815, 74.530 42.820, 74.525 42.820, 74.525 42.815))',
        4326
    )),
    0,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
),
(
    '00000000-0000-7000-8000-000000000406',
    'DEMO-SOK-0006',
    '00000000-0000-7000-8000-000000000004',
    1,
    ST_Multi(ST_GeomFromText(
        'POLYGON((74.535 42.815, 74.540 42.815, 74.540 42.820, 74.535 42.820, 74.535 42.815))',
        4326
    )),
    0,
    '{"data_source":"synthetic_demo","demo":true,"boundary_note":"Not cadastral data"}',
    '00000000-0000-7000-8000-000000000201',
    'archived', TRUE
)
ON CONFLICT (id) DO UPDATE SET
    cadastral_number = EXCLUDED.cadastral_number,
    admin_unit_id = EXCLUDED.admin_unit_id,
    category_id = EXCLUDED.category_id,
    geom = EXCLUDED.geom,
    attrs = EXCLUDED.attrs,
    status = EXCLUDED.status,
    is_deleted = EXCLUDED.is_deleted;

INSERT INTO land.parcel_right (
    id, parcel_id, subject_id, right_type_id, share, period, doc_ref
)
VALUES (
    '00000000-0000-7000-8000-000000000501',
    '00000000-0000-7000-8000-000000000401',
    '00000000-0000-7000-8000-000000000301',
    1,
    1.0000,
    daterange('2020-01-01', NULL, '[)'),
    'DEV-DOC-0001'
)
ON CONFLICT (id) DO NOTHING;

COMMIT;
