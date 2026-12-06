ALTER TABLE storage_cleanup_projects ADD COLUMN finalized_at timestamptz;
ALTER TABLE storage_cleanup_previews ADD COLUMN projects jsonb NOT NULL DEFAULT '[]';

CREATE OR REPLACE FUNCTION storage_cleanup_recovery_until(origin text, source_key text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT LEAST(trash.deleted_at + interval '168 hours', trash.finalized_at)
    FROM storage_cleanup_ref_project(origin, source_key) AS project
    JOIN storage_cleanup_projects AS trash USING (kind, project_id);
$$;
