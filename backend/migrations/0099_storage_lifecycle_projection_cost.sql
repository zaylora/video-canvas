CREATE OR REPLACE FUNCTION storage_lifecycle_tokens(document jsonb) RETURNS TABLE(ref text)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT SET search_path FROM CURRENT AS $$
BEGIN
    IF replace(lower(document::text), '_', '') !~ 'asset|imports|images|videos|audios|storagekey|objectkey|/files/|g[0-9]+/[0-9]{6}/|blob:' THEN
        RETURN;
    END IF;

    RETURN QUERY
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
    ), scalar AS MATERIALIZED (
        SELECT DISTINCT lower(replace(field, '_', '')) AS field, value #>> '{}' AS value
        FROM walk WHERE jsonb_typeof(value) IN ('string', 'number', 'boolean')
    ), urls AS MATERIALIZED (
        SELECT DISTINCT value FROM scalar WHERE strpos(value, '/files/') > 0 OR strpos(value, 'g') > 0 OR starts_with(value, 'blob:')
    ), tokens AS (
        SELECT CASE
            WHEN value ~ '^[0-9]{1,19}$' THEN CASE WHEN value::numeric > 0 THEN 'id:' || value::numeric::text END
            WHEN value <> '' THEN 'unknown'
        END AS token FROM scalar WHERE right(field, 7) = 'assetid' OR right(field, 8) = 'assetids'
            OR field IN ('asset', 'sourceasset', 'imports') OR field IN ('images', 'videos', 'audios') AND value ~ '^[0-9]+$'
        UNION ALL
        SELECT 'key:' || match[1] FROM urls CROSS JOIN LATERAL regexp_matches(value,
            '(?:/files/|(?:^|/)(?=g[0-9]+/[0-9]{6}/))([[:alnum:]_./-]+)', 'g') AS match
        UNION ALL
        SELECT 'unknown' FROM urls WHERE starts_with(value, 'blob:') OR value ~ '/files/[^[:space:]"<>]*[%]'
        UNION ALL
        SELECT 'key:' || value FROM scalar WHERE field IN ('storagekey', 'objectkey') AND length(value) <= 512 AND value ~ '^[[:alnum:]_./-]+$'
    )
    SELECT DISTINCT token FROM tokens WHERE token IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION storage_lifecycle_project_refs() RETURNS trigger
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
    added_ids bigint[];
    added_keys text[];
    target_id bigint;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        previous := to_jsonb(OLD);
        previous_key := storage_lifecycle_source_key(previous, TG_ARGV);
    END IF;
    IF TG_OP = 'DELETE' THEN
        DELETE FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key;
        RETURN OLD;
    END IF;
    current_row := to_jsonb(NEW);
    current_key := storage_lifecycle_source_key(current_row, TG_ARGV);
    IF previous_key = current_key AND previous->'user_id' IS NOT DISTINCT FROM current_row->'user_id'
        AND storage_lifecycle_document(TG_TABLE_NAME, previous)::text IS NOT DISTINCT FROM
            storage_lifecycle_document(TG_TABLE_NAME, current_row)::text THEN
        RETURN NEW;
    END IF;
    owner := COALESCE((current_row->>'user_id')::bigint, 0);
    IF TG_OP = 'UPDATE' THEN
        SELECT ARRAY(SELECT ref FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key) INTO previous_refs;
    END IF;
    SELECT ARRAY(SELECT ref FROM storage_lifecycle_tokens(storage_lifecycle_document(TG_TABLE_NAME, current_row))) INTO current_refs;
    IF TG_OP = 'UPDATE' AND previous_key = current_key AND owner = COALESCE((previous->>'user_id')::bigint, 0)
        AND previous_refs @> current_refs AND current_refs @> previous_refs THEN
        RETURN NEW;
    END IF;

    IF cardinality(current_refs) > 0 AND NOT previous_refs @> current_refs THEN
        SELECT ARRAY(SELECT unnest(current_refs) EXCEPT SELECT unnest(previous_refs)) INTO added_refs;
        IF 'unknown' = ANY(added_refs) THEN
            PERFORM lock_storage_lifecycle_unknown_ref();
            IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE state = 'deleting') THEN
                RAISE EXCEPTION 'storage lifecycle: ambiguous reference during asset deletion' USING ERRCODE = '23514';
            END IF;
        END IF;
        SELECT ARRAY(
            SELECT candidate::bigint FROM (
                SELECT CASE WHEN ref ~ '^id:[0-9]{1,19}$' THEN substring(ref FROM 4)::numeric END AS candidate
                FROM unnest(added_refs) AS ref
            ) AS parsed WHERE candidate <= 9223372036854775807
        ), ARRAY(SELECT substring(ref FROM 5) FROM unnest(added_refs) AS ref WHERE starts_with(ref, 'key:'))
        INTO added_ids, added_keys;
        FOR target_id IN SELECT id FROM assets WHERE id = ANY(added_ids) OR storage_key = ANY(added_keys)
            ORDER BY id FOR UPDATE LOOP
            IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE asset_id = target_id AND state IN ('trashed', 'deleting', 'deleted')) THEN
                RAISE EXCEPTION 'storage lifecycle: referenced asset is unavailable' USING ERRCODE = '23514';
            END IF;
        END LOOP;
        IF EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE state IN ('deleting', 'deleted')
            AND (asset_id = ANY(added_ids) OR storage_key = ANY(added_keys))) THEN
            RAISE EXCEPTION 'storage lifecycle: referenced asset is unavailable' USING ERRCODE = '23514';
        END IF;
    END IF;

    IF cardinality(previous_refs) > 0 THEN
        DELETE FROM storage_lifecycle_refs WHERE source = TG_TABLE_NAME AND source_key = previous_key;
    END IF;
    IF cardinality(current_refs) > 0 THEN
        INSERT INTO storage_lifecycle_refs (source, source_key, ref, owner_id)
            SELECT TG_TABLE_NAME, current_key, unnest(current_refs), owner;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER lifecycle_project_refs ON canvas_projects;
CREATE TRIGGER lifecycle_project_refs AFTER INSERT OR DELETE OR UPDATE OF id, user_id, title, payload_json, cover_asset_id
    ON canvas_projects FOR EACH ROW EXECUTE FUNCTION storage_lifecycle_project_refs('id');

DROP TRIGGER lifecycle_project_refs ON canvas_collaboration_events;
CREATE TRIGGER lifecycle_project_refs AFTER INSERT OR DELETE OR UPDATE OF canvas_id, revision, source, op_id, changes, undo
    ON canvas_collaboration_events FOR EACH ROW EXECUTE FUNCTION storage_lifecycle_project_refs('canvas_id', 'revision');
