CREATE TABLE product_plugins (
    plugin_id text PRIMARY KEY,
    active text NOT NULL,
    enabled boolean NOT NULL,
    revision bigint NOT NULL
);

CREATE TABLE product_plugin_versions (
    plugin_id text NOT NULL,
    version text NOT NULL,
    digest text NOT NULL,
    manifest json NOT NULL,
    archive bytea NOT NULL,
    PRIMARY KEY (plugin_id, version)
);

CREATE TABLE product_plugin_uploads (
    actor_id bigint PRIMARY KEY,
    token text NOT NULL,
    revision bigint NOT NULL,
    expires_at timestamptz NOT NULL,
    archive bytea NOT NULL
);
