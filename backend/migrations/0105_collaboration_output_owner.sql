ALTER TABLE generation_tasks ADD COLUMN output_owner_id BIGINT NOT NULL DEFAULT 0;

ALTER TABLE assets
    ADD COLUMN canvas_upload_id BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN canvas_upload_epoch BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN canvas_upload_actor BIGINT NOT NULL DEFAULT 0;
