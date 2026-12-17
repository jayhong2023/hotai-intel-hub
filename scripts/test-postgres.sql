-- Run only against an isolated database initialized with db/postgres_rls_schema.sql.
-- Use the bootstrap owner for setup. All assertions run as a non-owner under RLS.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE ROLE hotai_rls_test NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, organizations, lenses, sources, events,
  event_articles, org_perspectives, push_channels, push_logs TO hotai_rls_test;

INSERT INTO tenants (id, name, type) VALUES ('a', 'A', 'org'), ('b', 'B', 'org');
INSERT INTO organizations (id, tenant_id, parent_id, name, code, role_type) VALUES
  ('hq', 'a', NULL, 'HQ', 'HQ', 'group'),
  ('a1', 'a', 'hq', 'A1', 'A1', 'department'),
  ('a2', 'a', 'hq', 'A2', 'A2', 'department'),
  ('b1', 'b', NULL, 'B1', 'B1', 'department');
INSERT INTO lenses (id, tenant_id, org_id, name, prompt_standard, perspective_prompt)
  SELECT id, tenant_id, id, name, 'standard', 'prompt' FROM organizations;
INSERT INTO sources (id, tenant_id, org_id, name, url, connector_type, category, tier, tags)
  SELECT id, tenant_id, org_id, id, 'https://example.invalid/', 'rss', 'AI', 1, ARRAY['ai']
  FROM (VALUES ('public','__global__',NULL), ('tenant','a',NULL), ('hq','a','hq'),
               ('a1','a','a1'), ('a2','a','a2'), ('b1','b','b1')) AS s(id,tenant_id,org_id);
INSERT INTO events (id, tenant_scope, title, summary, category)
  SELECT id, id, id, 'summary', 'AI' FROM (VALUES ('a'), ('b'), ('__global__')) AS e(id);
INSERT INTO event_articles (id, tenant_scope, event_id, source_id, source_name, source_tier,
                            title, url, canonical_id, url_canon, title_hash, score_a, score_b, avg_score)
  SELECT id, tenant_scope, id, 'public', 'test', 1, title, 'https://example.invalid/',
         'canonical-' || id, 'url-' || id, 'hash-' || id, 80, 80, 80 FROM events;
INSERT INTO org_perspectives (id, tenant_id, event_id, org_id, lens_id, relevance_score,
                              final_score, impact_summary, action_advice)
  SELECT id, tenant_id, tenant_id, id, id, 80, 80, 'impact', 'advice' FROM organizations;
INSERT INTO push_channels (id, tenant_id, org_id, name, platform, webhook_url)
  SELECT id, tenant_id, id, name, 'webhook', 'https://example.invalid/' FROM organizations;
INSERT INTO push_logs (id, tenant_id, channel_id, org_id, platform, title, payload_preview, mode, status)
  SELECT id, tenant_id, id, org_id, platform, name, 'test', 'dry-run', 'ok' FROM push_channels;

SET LOCAL ROLE hotai_rls_test;
DO $$
DECLARE
  t text;
  n integer;
  stmt text;
BEGIN
  ASSERT current_user = 'hotai_rls_test';
  ASSERT NOT EXISTS (SELECT FROM tenants);
  ASSERT NOT EXISTS (SELECT FROM push_channels);
  ASSERT (SELECT array_agg(id) FROM events) = ARRAY['__global__'];
  PERFORM set_config('app.current_tenant_id', 'a', true);
  ASSERT NOT EXISTS (SELECT FROM push_channels);
  PERFORM set_config('app.current_org_id', 'a1', true);

  ASSERT (SELECT array_agg(id) FROM tenants) = ARRAY['a'];
  ASSERT (SELECT count(*) FROM organizations) = 3;
  ASSERT NOT EXISTS (SELECT FROM organizations WHERE id = 'b1');
  UPDATE tenants SET name = 'blocked' WHERE id = 'b';
  ASSERT NOT FOUND;
  UPDATE organizations SET name = 'blocked' WHERE id IN ('b1', 'a2');
  ASSERT NOT FOUND;
  ASSERT (SELECT array_agg(id ORDER BY id) FROM lenses) = ARRAY['a1','hq'];
  ASSERT (SELECT array_agg(id ORDER BY id) FROM sources WHERE 'ai' = ANY(tags))
    = ARRAY['a1','hq','public','tenant'];
  ASSERT (SELECT array_agg(id) FROM push_channels) = ARRAY['a1'];
  ASSERT (SELECT array_agg(id) FROM push_logs) = ARRAY['a1'];
  ASSERT (SELECT array_agg(p.id) FROM org_perspectives p JOIN events e ON e.id = p.event_id)
    = ARRAY['a1'];

  -- Fingerprints and the ingestion pipeline's three dedupe keys.
  ASSERT (SELECT count(*) FROM event_articles ea JOIN events e ON e.id = ea.event_id
          WHERE ea.published_at >= now() - interval '7 days') = 2;
  ASSERT NOT EXISTS (SELECT FROM event_articles WHERE canonical_id = 'canonical-b'
    OR url_canon = 'url-b' OR (title_hash = 'hash-b' AND published_at BETWEEN
    now() - interval '7 days' AND now() + interval '7 days'));
  ASSERT EXISTS (SELECT FROM event_articles WHERE canonical_id = 'canonical-a');

  -- Exercise UPDATE and DELETE by id alone. Shared reads must not grant writes.
  FOREACH t IN ARRAY ARRAY['lenses','sources','events','event_articles',
                           'org_perspectives','push_channels','push_logs'] LOOP
    EXECUTE format('UPDATE %I SET id = id WHERE id IN (''b1'',''b'',''a2'',''hq'',''__global__'',''public'')', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ' allowed a forbidden update';
    EXECUTE format('DELETE FROM %I WHERE id IN (''b1'',''b'',''a2'',''hq'',''__global__'',''public'')', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ' allowed a forbidden delete';
  END LOOP;

  UPDATE org_perspectives SET feedback = 'useful', escalated_to_org_id = 'hq' WHERE id = 'a1';
  ASSERT FOUND;
  UPDATE push_channels SET name = 'updated' WHERE id = 'a1';
  ASSERT FOUND;
  INSERT INTO events (id, tenant_scope, title, summary, category) VALUES ('new','a','test','test','AI');
  DELETE FROM events WHERE id = 'new';
  ASSERT FOUND;
  FOREACH stmt IN ARRAY ARRAY[
    $q$INSERT INTO events (id,tenant_scope,title,summary,category) VALUES ('bad','b','x','x','x')$q$,
    $q$INSERT INTO events (id,title,summary,category) VALUES ('bad','x','x','x')$q$,
    $q$UPDATE events SET tenant_scope = '__global__' WHERE id = 'a'$q$,
    $q$UPDATE event_articles SET event_id = 'b' WHERE id = 'a'$q$,
    $q$UPDATE org_perspectives SET lens_id = 'a2' WHERE id = 'a1'$q$,
    $q$UPDATE org_perspectives SET event_id = 'b' WHERE id = 'a1'$q$,
    $q$UPDATE org_perspectives SET escalated_to_org_id = 'b1' WHERE id = 'a1'$q$,
    $q$INSERT INTO push_channels (id,tenant_id,org_id,name,platform,webhook_url)
       VALUES ('bad','a','b1','test','webhook','https://example.invalid/')$q$,
    $q$UPDATE push_channels SET org_id = 'b1' WHERE id = 'a1'$q$,
    $q$UPDATE push_channels SET org_id = 'a2' WHERE id = 'a1'$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'Expected RLS violation for %', stmt;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  PERFORM set_config('app.current_org_id', 'hq', true);
  ASSERT (SELECT array_agg(id ORDER BY id) FROM org_perspectives) = ARRAY['a1','hq'];
  UPDATE org_perspectives SET feedback = 'blocked' WHERE id = 'a1';
  ASSERT NOT FOUND;
  PERFORM set_config('app.current_tenant_id', 'b', true);
  ASSERT NOT EXISTS (SELECT FROM push_channels);
  PERFORM set_config('app.current_org_id', 'b1', true);
  ASSERT (SELECT array_agg(id) FROM push_channels) = ARRAY['b1'];
  ASSERT NOT EXISTS (SELECT FROM events WHERE id = 'a');
  ASSERT NOT EXISTS (SELECT FROM event_articles WHERE id = 'a');
  PERFORM set_config('app.current_tenant_id', '__global__', true);
  DELETE FROM events;
  ASSERT NOT FOUND;
END $$;
ROLLBACK;
\echo PostgreSQL RLS checks passed
