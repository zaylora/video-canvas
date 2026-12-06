CREATE FUNCTION lock_storage_lifecycle_unknown_ref() RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF NOT pg_try_advisory_xact_lock_shared(168, 97) THEN
        RAISE EXCEPTION 'storage lifecycle: concurrent reference check' USING ERRCODE = '40001';
    END IF;
    PERFORM id FROM storage_lifecycle_policy WHERE id FOR SHARE;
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
        PERFORM lock_storage_lifecycle_unknown_ref();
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

CREATE FUNCTION serialize_storage_lifecycle_unknown_ref() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    PERFORM lock_storage_lifecycle_unknown_ref();
    RETURN NEW;
END;
$$;

CREATE TRIGGER serialize_lifecycle_unknown_ref BEFORE INSERT ON storage_lifecycle_refs
    FOR EACH ROW WHEN (NEW.ref = 'unknown') EXECUTE FUNCTION serialize_storage_lifecycle_unknown_ref();

CREATE FUNCTION bump_storage_lifecycle_snapshots() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF NEW.state = 'deleting' THEN
        UPDATE storage_lifecycle_policy SET revision = revision WHERE id;
    END IF;
    UPDATE assets SET byte_size = byte_size WHERE id = NEW.asset_id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER bump_lifecycle_snapshots BEFORE UPDATE OF state ON storage_lifecycle_items
    FOR EACH ROW WHEN (NEW.state IN ('trashed', 'deleting') AND OLD.state <> NEW.state)
    EXECUTE FUNCTION bump_storage_lifecycle_snapshots();

CREATE OR REPLACE FUNCTION storage_lifecycle_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM (
            SELECT to_regclass(source) AS relation, 'lifecycle_project_refs' AS trigger_name FROM storage_lifecycle_sources()
            UNION ALL SELECT 'storage_lifecycle_refs'::regclass, 'serialize_lifecycle_unknown_ref'
            UNION ALL SELECT 'storage_lifecycle_items'::regclass, 'bump_lifecycle_snapshots'
        ) AS required WHERE NOT EXISTS (
            SELECT 1 FROM pg_trigger WHERE tgrelid = required.relation
                AND tgname = required.trigger_name AND tgenabled IN ('O','A')
        )
    ) AND current_setting('session_replication_role') = 'origin';
$$;
