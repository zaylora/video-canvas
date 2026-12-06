CREATE TABLE storage_cleanup_projects (
    kind text NOT NULL CHECK (kind IN ('canvas','drama')),
    project_id bigint NOT NULL,
    user_id bigint NOT NULL,
    title text NOT NULL,
    deleted_at timestamptz NOT NULL,
    PRIMARY KEY (kind, project_id)
);
CREATE INDEX storage_cleanup_projects_owner ON storage_cleanup_projects (user_id, deleted_at DESC);

CREATE FUNCTION storage_cleanup_track_project() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    project_kind text := CASE TG_TABLE_NAME WHEN 'canvas_projects' THEN 'canvas' ELSE 'drama' END;
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM storage_cleanup_projects WHERE kind=project_kind AND project_id=OLD.id;
        RETURN OLD;
    END IF;
    IF TG_TABLE_NAME='canvas_projects' AND to_jsonb(NEW)->>'drama_id' IS NOT NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.deleted_at IS NULL THEN
        DELETE FROM storage_cleanup_projects WHERE kind=project_kind AND project_id=NEW.id;
    ELSIF OLD.deleted_at IS NULL AND current_setting('videocanvas.retiring_project', true) IS DISTINCT FROM 'true' THEN
        INSERT INTO storage_cleanup_projects(kind, project_id, user_id, title, deleted_at)
        VALUES(project_kind, NEW.id, NEW.user_id, NEW.title, NEW.deleted_at);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER storage_cleanup_track_project AFTER UPDATE OF deleted_at OR DELETE ON canvas_projects
FOR EACH ROW EXECUTE FUNCTION storage_cleanup_track_project();
CREATE TRIGGER storage_cleanup_track_project AFTER UPDATE OF deleted_at OR DELETE ON drama_projects
FOR EACH ROW EXECUTE FUNCTION storage_cleanup_track_project();

CREATE FUNCTION storage_cleanup_ref_project(origin text, source_key text)
RETURNS TABLE (kind text, project_id bigint)
LANGUAGE plpgsql STABLE SET search_path FROM CURRENT AS $$
DECLARE
    source_id text := substring(source_key FROM '^\[([0-9]{1,18})(?:\]|, )');
    canvas_id bigint;
    drama_id bigint;
BEGIN
    CASE origin
        WHEN 'canvas_projects', 'canvas_collaboration_records', 'canvas_collaboration_events',
             'canvas_collaboration_checkpoints', 'canvas_media_drafts' THEN canvas_id := source_id::bigint;
        WHEN 'canvas_agent_suggestions' THEN SELECT suggestion.canvas_id INTO canvas_id FROM canvas_agent_suggestions suggestion
            WHERE suggestion.id=substring(source_key FROM '^\["([a-zA-Z0-9_-]+)"\]$');
        WHEN 'drama_projects' THEN drama_id := source_id::bigint;
        WHEN 'drama_episodes' THEN SELECT episode.drama_id INTO drama_id FROM drama_episodes episode WHERE episode.id=source_id::bigint;
        WHEN 'drama_script_characters' THEN SELECT character.drama_id INTO drama_id FROM drama_script_characters character WHERE character.id=source_id::bigint;
        WHEN 'drama_script_locations' THEN SELECT location.drama_id INTO drama_id FROM drama_script_locations location WHERE location.id=source_id::bigint;
        WHEN 'drama_script_elements' THEN SELECT element.drama_id INTO drama_id FROM drama_script_elements element WHERE element.id=source_id::bigint;
        WHEN 'drama_segments' THEN SELECT episode.drama_id INTO drama_id FROM drama_segments segment JOIN drama_episodes episode ON episode.id=segment.episode_id WHERE segment.id=source_id::bigint;
        WHEN 'drama_episode_timelines' THEN SELECT episode.drama_id INTO drama_id FROM drama_episodes episode WHERE episode.id=source_id::bigint;
        ELSE RETURN;
    END CASE;
    IF canvas_id IS NOT NULL THEN
        SELECT canvas.drama_id INTO drama_id FROM canvas_projects canvas WHERE canvas.id=canvas_id;
    END IF;
    IF drama_id IS NOT NULL THEN
        RETURN QUERY SELECT 'drama'::text, drama_id;
    ELSIF canvas_id IS NOT NULL THEN
        RETURN QUERY SELECT 'canvas'::text, canvas_id;
    END IF;
END;
$$;

CREATE FUNCTION storage_cleanup_recovery_until(origin text, source_key text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT trash.deleted_at + interval '168 hours'
    FROM storage_cleanup_ref_project(origin, source_key) AS project
    JOIN storage_cleanup_projects AS trash USING (kind, project_id);
$$;

CREATE VIEW storage_cleanup_effective_refs AS
SELECT refs.* FROM storage_lifecycle_refs refs
WHERE COALESCE(storage_cleanup_recovery_until(refs.source, refs.source_key) > now(), true);
