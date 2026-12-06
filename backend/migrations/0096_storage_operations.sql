ALTER TABLE storage_configs ADD COLUMN retired_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN output_storage_id bigint NOT NULL DEFAULT 0;
ALTER TABLE canvas_compose_jobs ADD COLUMN output_storage_id bigint NOT NULL DEFAULT 0;
ALTER TABLE drama_jobs ADD COLUMN output_storage_id bigint NOT NULL DEFAULT 0;

CREATE INDEX idx_generation_tasks_output_storage_id ON generation_tasks (output_storage_id) WHERE output_storage_id > 0;
CREATE INDEX idx_canvas_compose_jobs_output_storage_id ON canvas_compose_jobs (output_storage_id) WHERE output_storage_id > 0;
CREATE INDEX idx_drama_jobs_output_storage_id ON drama_jobs (output_storage_id) WHERE output_storage_id > 0;

UPDATE generation_tasks SET output_storage_id = COALESCE((SELECT id FROM storage_configs WHERE is_default), 0)
WHERE kind <> 'text' AND status NOT IN ('succeeded', 'failed', 'canceled', 'expired');
UPDATE canvas_compose_jobs SET output_storage_id = COALESCE((SELECT id FROM storage_configs WHERE is_default), 0)
WHERE status IN ('pending', 'running');
UPDATE drama_jobs SET output_storage_id = COALESCE((SELECT id FROM storage_configs WHERE is_default), 0)
WHERE step = 'compose' AND status IN ('queued', 'running');

CREATE FUNCTION pin_storage_job_bucket() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.output_storage_id <> 0 OR (TG_NARGS > 0 AND to_jsonb(NEW)->>TG_ARGV[0] <> TG_ARGV[1]) THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock_shared(169, 1);
    NEW.output_storage_id := COALESCE((SELECT id FROM storage_configs WHERE is_default AND retired_at IS NULL), 0);
    RETURN NEW;
END;
$$;
CREATE TRIGGER pin_generation_bucket BEFORE INSERT ON generation_tasks FOR EACH ROW
    WHEN (NEW.kind <> 'text') EXECUTE FUNCTION pin_storage_job_bucket();
CREATE TRIGGER pin_canvas_compose_bucket BEFORE INSERT ON canvas_compose_jobs FOR EACH ROW EXECUTE FUNCTION pin_storage_job_bucket();
CREATE TRIGGER pin_drama_compose_bucket BEFORE INSERT ON drama_jobs FOR EACH ROW EXECUTE FUNCTION pin_storage_job_bucket('step', 'compose');

CREATE FUNCTION guard_storage_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    bucket_id bigint := (to_jsonb(NEW)->>TG_ARGV[0])::bigint;
BEGIN
    IF bucket_id IS NULL OR bucket_id = 0 THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND bucket_id IS NOT DISTINCT FROM (to_jsonb(OLD)->>TG_ARGV[0])::bigint THEN
        RETURN NEW;
    END IF;
    PERFORM id FROM storage_configs WHERE id = bucket_id AND retired_at IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'storage target unavailable' USING ERRCODE = '23503';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER guard_asset_bucket BEFORE INSERT OR UPDATE OF storage_id ON assets FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_upload_bucket BEFORE INSERT OR UPDATE OF storage_id ON asset_upload_intents FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_write_bucket BEFORE INSERT OR UPDATE OF storage_id ON storage_quota_writes FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_avatar_bucket BEFORE INSERT OR UPDATE OF avatar_storage_id ON users FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('avatar_storage_id');
CREATE TRIGGER guard_preset_bucket BEFORE INSERT OR UPDATE OF preview_storage_id ON drama_presets FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('preview_storage_id');
CREATE TRIGGER guard_skill_import_bucket BEFORE INSERT OR UPDATE OF storage_id ON agent_skill_imports FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_skill_version_bucket BEFORE INSERT OR UPDATE OF storage_id ON agent_skill_versions FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_image_processor_bucket BEFORE INSERT OR UPDATE OF storage_id ON image_processors FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_delivery_stage_bucket BEFORE INSERT OR UPDATE OF storage_id ON canvas_delivery_stages FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_media_draft_bucket BEFORE INSERT OR UPDATE OF storage_id ON canvas_media_drafts FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('storage_id');
CREATE TRIGGER guard_generation_bucket BEFORE INSERT OR UPDATE OF output_storage_id ON generation_tasks FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('output_storage_id');
CREATE TRIGGER guard_canvas_compose_bucket BEFORE INSERT OR UPDATE OF output_storage_id ON canvas_compose_jobs FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('output_storage_id');
CREATE TRIGGER guard_drama_compose_bucket BEFORE INSERT OR UPDATE OF output_storage_id ON drama_jobs FOR EACH ROW EXECUTE FUNCTION guard_storage_reference('output_storage_id');

CREATE TABLE storage_switches (
    token text PRIMARY KEY,
    actor_id bigint NOT NULL,
    source_id bigint NOT NULL,
    target_id bigint NOT NULL,
    target_version bigint NOT NULL,
    observed_revision bigint NOT NULL,
    revision bigint NOT NULL DEFAULT 0,
    kind text NOT NULL,
    probe json NOT NULL,
    checked_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    committed_at timestamptz
);
CREATE UNIQUE INDEX idx_storage_switches_revision ON storage_switches (revision) WHERE revision > 0;

CREATE TABLE storage_health_checks (
    storage_id bigint PRIMARY KEY,
    version bigint NOT NULL,
    checked_at timestamptz NOT NULL,
    result json NOT NULL
);

CREATE TABLE storage_usage_samples (
    storage_id bigint NOT NULL,
    sample_day date NOT NULL,
    bytes bigint NOT NULL,
    sampled_at timestamptz NOT NULL,
    PRIMARY KEY (storage_id, sample_day)
);

CREATE TABLE storage_alert_settings (
    storage_id bigint PRIMARY KEY,
    capacity_bytes bigint NOT NULL DEFAULT 0,
    growth_bytes bigint NOT NULL DEFAULT 0
);

CREATE TABLE storage_instance_observations (
    id text PRIMARY KEY,
    hostname text NOT NULL,
    worker boolean NOT NULL DEFAULT false,
    storage_id bigint NOT NULL,
    revision bigint NOT NULL,
    observed_at timestamptz NOT NULL
);
CREATE INDEX idx_storage_instance_observations_observed_at ON storage_instance_observations (observed_at);
