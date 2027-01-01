-- 只保存运维确认接管时移出的上传版本，原版本 ID 不复用。
CREATE TABLE ai_plugin_upload_archives (
    id bigint PRIMARY KEY,
    plugin_key varchar(30) NOT NULL,
    version_json json NOT NULL,
    archived_at timestamptz NOT NULL
);
