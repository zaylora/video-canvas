CREATE TABLE storage_lifecycle_policy (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    revision bigint NOT NULL DEFAULT 1,
    mode text NOT NULL DEFAULT 'observe' CHECK (mode IN ('observe', 'recycle', 'manual', 'automatic')),
    retention_days integer NOT NULL DEFAULT 14 CHECK (retention_days >= 2),
    recycle_days integer NOT NULL DEFAULT 7 CHECK (recycle_days >= 1),
    pilot_user_id bigint NOT NULL DEFAULT 0,
    starts_at timestamptz NOT NULL DEFAULT now(),
    include_existing boolean NOT NULL DEFAULT false
);
INSERT INTO storage_lifecycle_policy DEFAULT VALUES;

CREATE TABLE storage_lifecycle_items (
    asset_id bigint PRIMARY KEY,
    user_id bigint NOT NULL,
    storage_id bigint NOT NULL,
    storage_key text NOT NULL,
    byte_size bigint NOT NULL,
    state text NOT NULL CHECK (state IN ('notified', 'kept', 'restored', 'trashed', 'deleting', 'deleted')),
    policy_revision bigint NOT NULL,
    notified_at timestamptz,
    expires_at timestamptz,
    purge_at timestamptz,
    next_attempt_at timestamptz,
    lease_until timestamptz,
    lease_token text,
    attempts integer NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);
CREATE INDEX storage_lifecycle_items_owner ON storage_lifecycle_items (user_id, state, asset_id DESC);
CREATE INDEX storage_lifecycle_items_due ON storage_lifecycle_items (state, next_attempt_at, expires_at, purge_at);
CREATE INDEX storage_lifecycle_items_key ON storage_lifecycle_items (storage_key) WHERE state = 'deleting' OR state = 'deleted';

CREATE TABLE storage_lifecycle_events (
    id bigserial PRIMARY KEY,
    asset_id bigint NOT NULL,
    actor_id bigint NOT NULL,
    action text NOT NULL,
    detail text NOT NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX storage_lifecycle_events_asset ON storage_lifecycle_events (asset_id, id DESC);

CREATE TABLE storage_lifecycle_batches (
    id text PRIMARY KEY,
    actor_id bigint NOT NULL,
    policy_revision bigint NOT NULL,
    kind text NOT NULL CHECK (kind IN ('existing', 'delete', 'retry')),
    snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
    confirmed_at timestamptz,
    applied integer NOT NULL DEFAULT 0
);
CREATE INDEX storage_lifecycle_batches_created ON storage_lifecycle_batches (created_at DESC);

CREATE TABLE storage_lifecycle_approvals (
    asset_id bigint PRIMARY KEY,
    batch_id text NOT NULL CONSTRAINT fk_storage_lifecycle_approvals_batch REFERENCES storage_lifecycle_batches(id),
    policy_starts_at timestamptz NOT NULL
);

CREATE TABLE storage_lifecycle_refs (
    source text NOT NULL,
    source_key text NOT NULL,
    ref text NOT NULL,
    owner_id bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (source, source_key, ref)
);
CREATE INDEX storage_lifecycle_refs_lookup ON storage_lifecycle_refs (ref, owner_id, source);

CREATE FUNCTION storage_lifecycle_tokens(document jsonb) RETURNS TABLE(ref text)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    WITH RECURSIVE walk(field, value) AS (
        SELECT ''::text, document
        UNION ALL
        SELECT child.field, child.value FROM walk
        CROSS JOIN LATERAL (
            SELECT key, item FROM jsonb_each(CASE jsonb_typeof(walk.value) WHEN 'object' THEN walk.value ELSE '{}'::jsonb END) AS e(key,item)
            UNION ALL
            SELECT 'assetId', to_jsonb(key) FROM jsonb_object_keys(CASE WHEN lower(replace(walk.field, '_', '')) = 'paramassets'
                AND jsonb_typeof(walk.value) = 'object' THEN walk.value ELSE '{}'::jsonb END) AS key
            UNION ALL
            SELECT walk.field, item FROM jsonb_array_elements(CASE jsonb_typeof(walk.value) WHEN 'array' THEN walk.value ELSE '[]'::jsonb END) AS a(item)
        ) AS child(field,value)
    ), scalar AS (
        SELECT lower(replace(field, '_', '')) AS field, value #>> '{}' AS value
        FROM walk WHERE jsonb_typeof(value) IN ('string', 'number', 'boolean')
    )
    SELECT DISTINCT token.ref FROM scalar CROSS JOIN LATERAL (
        SELECT CASE
            WHEN value ~ '^[0-9]{1,19}$' THEN CASE WHEN value::numeric > 0 THEN 'id:' || value::numeric::text END
            WHEN value <> '' THEN 'unknown'
        END WHERE field ~ 'assetids?$' OR field IN ('asset', 'sourceasset', 'imports')
            OR field IN ('images', 'videos', 'audios') AND value ~ '^[0-9]+$'
        UNION ALL
        SELECT 'key:' || match[1] FROM regexp_matches(value,
            '(?:/files/|(?:^|/)(?=g[0-9]+/[0-9]{6}/))([[:alnum:]_./-]+)', 'g') AS match
        UNION ALL
        SELECT 'unknown' WHERE value ~ '/files/[^[:space:]"<>]*[%]' OR value ~ '^blob:'
        UNION ALL
        SELECT 'key:' || value WHERE field IN ('storagekey', 'objectkey') AND length(value) <= 512 AND value ~ '^[[:alnum:]_./-]+$'
    ) AS token(ref) WHERE token.ref IS NOT NULL;
$$;

CREATE FUNCTION storage_lifecycle_document(source text, row_data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN source = 'generation_tasks' THEN CASE WHEN row_data->>'status' IN ('pending', 'queued', 'running', 'finalizing')
            THEN jsonb_build_array(row_data->'input_json', row_data->'editor_prompt', row_data->'provider_state', row_data->'output_json') END
        WHEN source = 'canvas_compose_jobs' THEN CASE WHEN row_data->>'status' NOT IN ('succeeded', 'failed', 'canceled', 'expired') THEN row_data->'inputs' END
        WHEN source = 'drama_jobs' AND row_data->>'status' IN ('succeeded', 'failed', 'canceled', 'expired') THEN NULL
        ELSE row_data
    END;
$$;

CREATE FUNCTION storage_lifecycle_source_key(row_data jsonb, key_fields text[]) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
    SELECT jsonb_agg(row_data->key ORDER BY position)::text FROM unnest(key_fields) WITH ORDINALITY AS fields(key, position);
$$;

CREATE FUNCTION storage_lifecycle_project_refs() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    previous jsonb;
    current_row jsonb;
    previous_key text;
    current_key text;
    owner bigint;
    previous_refs text[] := ARRAY[]::text[];
    current_refs text[];
    added_refs text[];
    target_id bigint;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        previous := to_jsonb(OLD);
        previous_key := storage_lifecycle_source_key(previous, TG_ARGV);
        SELECT ARRAY(SELECT ref FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key) INTO previous_refs;
    END IF;
    IF TG_OP = 'DELETE' THEN
        DELETE FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key;
        RETURN OLD;
    END IF;
    current_row := to_jsonb(NEW);
    current_key := storage_lifecycle_source_key(current_row, TG_ARGV);
    IF previous_key = current_key AND storage_lifecycle_document(TG_TABLE_NAME, previous) IS NOT DISTINCT FROM
        storage_lifecycle_document(TG_TABLE_NAME, current_row) THEN
        RETURN NEW;
    END IF;
    owner := COALESCE((current_row->>'user_id')::bigint, 0);
    SELECT ARRAY(SELECT ref FROM storage_lifecycle_tokens(storage_lifecycle_document(TG_TABLE_NAME, current_row))) INTO current_refs;
    SELECT ARRAY(SELECT unnest(current_refs) EXCEPT SELECT unnest(previous_refs)) INTO added_refs;
    IF 'unknown' = ANY(added_refs) THEN
        PERFORM pg_advisory_xact_lock_shared(168, 97);
        IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE state = 'deleting') THEN
            RAISE EXCEPTION 'storage lifecycle: ambiguous reference during asset deletion' USING ERRCODE = '23514';
        END IF;
    END IF;
    FOR target_id IN SELECT id FROM assets WHERE id IN (
        SELECT substring(ref FROM 4)::numeric FROM unnest(added_refs) AS ref WHERE ref LIKE 'id:%'
        AND substring(ref FROM 4) ~ '^[0-9]+$'
    ) OR storage_key IN (SELECT substring(ref FROM 5) FROM unnest(added_refs) AS ref WHERE ref LIKE 'key:%')
    ORDER BY id FOR UPDATE LOOP
        IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE asset_id = target_id AND state IN ('trashed', 'deleting', 'deleted')) THEN
            RAISE EXCEPTION 'storage lifecycle: referenced asset is unavailable' USING ERRCODE = '23514';
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE state IN ('deleting', 'deleted') AND (
        asset_id IN (SELECT substring(ref FROM 4)::numeric FROM unnest(added_refs) AS ref WHERE ref LIKE 'id:%')
        OR storage_key IN (SELECT substring(ref FROM 5) FROM unnest(added_refs) AS ref WHERE ref LIKE 'key:%')
    )) THEN
        RAISE EXCEPTION 'storage lifecycle: referenced asset is unavailable' USING ERRCODE = '23514';
    END IF;
    DELETE FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key;
    INSERT INTO storage_lifecycle_refs (source, source_key, ref, owner_id)
        SELECT TG_TABLE_NAME, current_key, unnest(current_refs), owner;
    RETURN NEW;
END;
$$;

CREATE FUNCTION storage_lifecycle_sources() RETURNS TABLE(source text, fields text[])
LANGUAGE sql IMMUTABLE AS $$
    SELECT key, ARRAY(SELECT jsonb_array_elements_text(value)) FROM jsonb_each('{
        "canvas_projects":["id"], "canvas_collaboration_records":["canvas_id","kind","record_id"],
        "canvas_collaboration_events":["canvas_id","revision"], "canvas_collaboration_checkpoints":["canvas_id","epoch","revision"],
        "canvas_media_drafts":["canvas_id","actor_id","draft_id"], "canvas_compose_jobs":["id"], "canvas_agent_suggestions":["id"],
        "asset_library_items":["id"], "drama_projects":["id"], "drama_episodes":["id"], "drama_segments":["id"],
        "drama_episode_timelines":["episode_id"], "drama_jobs":["id"], "drama_script_characters":["id"],
        "drama_script_locations":["id"], "drama_script_elements":["id"], "drama_prompts":["id"], "drama_source_drafts":["id"],
        "generation_tasks":["id"], "storyboard_split_jobs":["id"], "marketing_projects":["id"], "marketing_rounds":["id"],
        "marketing_scripts":["id"], "marketing_step_runs":["id"], "canvas_deliveries":["id"], "drama_deliveries":["id"],
        "canvas_delivery_stages":["storage_key"], "virtual_human_images":["id"], "virtual_human_image_filings":["id"],
        "showcase_items":["id"], "conversation_records":["id"], "filing_batch_items":["id"]
    }'::jsonb);
$$;

CREATE FUNCTION storage_lifecycle_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM storage_lifecycle_sources() AS required WHERE NOT EXISTS (
            SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass(required.source)
                AND tgname = 'lifecycle_project_refs' AND tgenabled IN ('O','A')
        )
    ) AND current_setting('session_replication_role') = 'origin';
$$;

CREATE FUNCTION storage_lifecycle_expected_refs(name text, fields text[]) RETURNS TABLE(source_key text, ref text, owner_id bigint)
LANGUAGE plpgsql STABLE SET search_path FROM CURRENT AS $$
BEGIN
    RETURN QUERY EXECUTE format('SELECT storage_lifecycle_source_key(row_data, $2), token.ref, COALESCE((row_data->>''user_id'')::bigint, 0)
        FROM %I AS source_row CROSS JOIN LATERAL to_jsonb(source_row) AS doc(row_data)
        CROSS JOIN LATERAL storage_lifecycle_tokens(storage_lifecycle_document($1, row_data)) AS token', name)
    USING name, fields;
END;
$$;

DO $$
DECLARE
    source text;
    fields text[];
BEGIN
    FOR source, fields IN SELECT * FROM storage_lifecycle_sources() ORDER BY 1 LOOP
        EXECUTE format('CREATE TRIGGER lifecycle_project_refs AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION storage_lifecycle_project_refs(%s)',
            source, (SELECT string_agg(quote_literal(field), ',') FROM unnest(fields) AS field));
        INSERT INTO storage_lifecycle_refs SELECT source, expected.* FROM storage_lifecycle_expected_refs(source, fields) AS expected;
    END LOOP;
END;
$$;
