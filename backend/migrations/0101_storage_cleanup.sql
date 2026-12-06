ALTER TABLE storage_lifecycle_items ADD COLUMN self_service boolean NOT NULL DEFAULT false;
ALTER TABLE storage_lifecycle_items ADD COLUMN file_name text NOT NULL DEFAULT '';
ALTER TABLE storage_lifecycle_items ADD COLUMN kind text NOT NULL DEFAULT '';
ALTER TABLE storage_lifecycle_items ADD COLUMN source text NOT NULL DEFAULT '';
ALTER TABLE storage_lifecycle_items ADD COLUMN sha256 text NOT NULL DEFAULT '';

UPDATE storage_lifecycle_items item SET file_name=asset.file_name,kind=asset.kind,source=asset.source,sha256=asset.sha256
FROM assets asset WHERE item.asset_id=asset.id AND item.user_id=asset.user_id;

CREATE TABLE storage_cleanup_previews (
    id text PRIMARY KEY,
    user_id bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('trash', 'purge')),
    snapshot jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
    confirmed_at timestamptz
);
CREATE INDEX storage_cleanup_previews_expires ON storage_cleanup_previews (expires_at);

CREATE TABLE storage_cleanup_holds (
    asset_id bigint PRIMARY KEY,
    reason text NOT NULL,
    actor_id bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
