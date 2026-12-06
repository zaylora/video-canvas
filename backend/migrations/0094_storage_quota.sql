CREATE TABLE storage_quota_policies (
    id BIGSERIAL PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('draft', 'published', 'cancelled')),
    base_id BIGINT NOT NULL DEFAULT 0,
    default_bytes BIGINT CHECK (default_bytes >= 0),
    plans JSONB NOT NULL DEFAULT '{}',
    actor_id BIGINT NOT NULL,
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_at TIMESTAMPTZ,
    preview_id TEXT NOT NULL DEFAULT '',
    preview_actor_id BIGINT,
    preview_at TIMESTAMPTZ,
    preview_effective_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX storage_quota_single_draft ON storage_quota_policies (state) WHERE state = 'draft';
CREATE INDEX storage_quota_policy_effective ON storage_quota_policies (effective_at DESC, id DESC) WHERE state = 'published';
INSERT INTO storage_quota_policies (state, actor_id, reason, effective_at)
VALUES ('published', 0, '初始策略', '2000-01-01 00:00:00+00');

CREATE TABLE storage_quota_entitlements (
    user_id BIGINT PRIMARY KEY CONSTRAINT fk_storage_quota_entitlements_user REFERENCES users (id) ON DELETE CASCADE,
    revision BIGINT NOT NULL CHECK (revision > 0),
    plan_key TEXT NOT NULL DEFAULT '',
    override_bytes BIGINT CHECK (override_bytes >= 0),
    grant_bytes BIGINT NOT NULL DEFAULT 0 CHECK (grant_bytes >= 0),
    grant_expires_at TIMESTAMPTZ,
    CHECK ((grant_bytes > 0) = (grant_expires_at IS NOT NULL))
);

CREATE TABLE storage_quota_audit (
    id BIGSERIAL PRIMARY KEY,
    actor_id BIGINT NOT NULL,
    target_user_id BIGINT,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    before_value JSONB,
    after_value JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX storage_quota_audit_user ON storage_quota_audit (target_user_id, id DESC);

CREATE TABLE storage_quota_delegations (
    admin_id BIGINT NOT NULL CONSTRAINT fk_storage_quota_delegations_admin REFERENCES users (id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL CONSTRAINT fk_storage_quota_delegations_user REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (admin_id, user_id)
);

CREATE TABLE storage_copy_permissions (
    recipient_id BIGINT NOT NULL CONSTRAINT fk_storage_copy_permissions_recipient REFERENCES users (id) ON DELETE CASCADE,
    sender_id BIGINT NOT NULL CONSTRAINT fk_storage_copy_permissions_sender REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (recipient_id, sender_id),
    CHECK (recipient_id <> sender_id)
);

CREATE TABLE storage_quota_operations (
    key TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('reserved', 'settled', 'released')),
    request JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE TABLE storage_quota_reservations (
    operation_key TEXT NOT NULL CONSTRAINT fk_storage_quota_reservations_operation REFERENCES storage_quota_operations (key) ON DELETE CASCADE,
    user_id BIGINT NOT NULL CONSTRAINT fk_storage_quota_reservations_user REFERENCES users (id) ON DELETE CASCADE,
    bytes BIGINT NOT NULL CHECK (bytes > 0),
    policy_id BIGINT NOT NULL CONSTRAINT fk_storage_quota_reservations_policy REFERENCES storage_quota_policies (id),
    PRIMARY KEY (operation_key, user_id)
);
CREATE INDEX storage_quota_reservations_user ON storage_quota_reservations (user_id);

ALTER TABLE asset_upload_intents
    ADD COLUMN staging_key TEXT NOT NULL DEFAULT '',
    ADD COLUMN staging_cleaned_at TIMESTAMPTZ,
    ADD COLUMN completion_lease_until TIMESTAMPTZ,
    ADD COLUMN cancelled_at TIMESTAMPTZ;

INSERT INTO storage_quota_operations (key, state, request, created_at)
SELECT 'direct:' || intent.storage_key, 'reserved', jsonb_build_object(intent.user_id::text, intent.declared_size), COALESCE(intent.created_at, now())
FROM asset_upload_intents intent INNER JOIN users ON users.id = intent.user_id
WHERE intent.completed_at IS NULL AND intent.declared_size > 0
AND NOT EXISTS (SELECT FROM assets WHERE assets.storage_key = intent.storage_key);

INSERT INTO storage_quota_reservations (operation_key, user_id, bytes, policy_id)
SELECT 'direct:' || intent.storage_key, intent.user_id, intent.declared_size, 1
FROM asset_upload_intents intent INNER JOIN storage_quota_operations op ON op.key = 'direct:' || intent.storage_key;

CREATE TABLE storage_quota_writes (
    storage_key TEXT PRIMARY KEY,
    storage_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    operation_key TEXT NOT NULL CONSTRAINT uni_storage_quota_writes_operation_key UNIQUE
        CONSTRAINT fk_storage_quota_writes_operation REFERENCES storage_quota_operations (key),
    parent_task_id BIGINT,
    parent_bytes BIGINT NOT NULL DEFAULT 0,
    parent_policy_id BIGINT,
    cleanup_after TIMESTAMPTZ NOT NULL,
    cleanup_token TEXT NOT NULL DEFAULT '',
    cleanup_lease_until TIMESTAMPTZ,
    cleaned_at TIMESTAMPTZ
);
CREATE INDEX storage_quota_writes_cleanup ON storage_quota_writes (cleanup_after) WHERE cleaned_at IS NULL;
CREATE INDEX storage_quota_writes_storage ON storage_quota_writes (storage_id) WHERE cleaned_at IS NULL;

CREATE FUNCTION settle_storage_quota_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    pending storage_quota_writes%ROWTYPE;
    reserved_size BIGINT;
    task_status TEXT;
BEGIN
    SELECT g.status INTO task_status FROM generation_tasks g
        JOIN storage_quota_writes w ON w.parent_task_id = g.id
        WHERE w.storage_key = NEW.storage_key FOR NO KEY UPDATE OF g;
    IF task_status IN ('failed', 'canceled', 'expired') THEN
        RAISE EXCEPTION 'generation no longer accepts storage writes' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO pending FROM storage_quota_writes WHERE storage_key = NEW.storage_key FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    SELECT bytes INTO reserved_size FROM storage_quota_reservations
        WHERE operation_key = pending.operation_key AND user_id = pending.user_id;
    IF pending.cleanup_token <> '' OR pending.storage_id <> NEW.storage_id OR pending.user_id <> NEW.user_id
        OR reserved_size IS NULL OR NEW.byte_size <= 0 OR NEW.byte_size > reserved_size THEN
        RAISE EXCEPTION 'storage reservation cannot be settled' USING ERRCODE = '23514';
    END IF;
    DELETE FROM storage_quota_reservations WHERE operation_key = pending.operation_key;
    UPDATE storage_quota_operations SET state = 'settled', finished_at = clock_timestamp() WHERE key = pending.operation_key;
    DELETE FROM storage_quota_writes WHERE storage_key = NEW.storage_key;
    RETURN NEW;
END;
$$;
CREATE TRIGGER settle_storage_quota_write AFTER INSERT ON assets
    FOR EACH ROW EXECUTE FUNCTION settle_storage_quota_write();

ALTER TABLE assets ADD COLUMN generation_output_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX assets_generation_output_key ON assets (task_id, generation_output_key)
    WHERE task_id IS NOT NULL AND generation_output_key <> '';

CREATE FUNCTION close_storage_quota_generation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    generation_key TEXT := 'generation:' || NEW.id;
BEGIN
    UPDATE storage_quota_operations SET state = 'settled', finished_at = clock_timestamp()
    WHERE key = generation_key AND state = 'reserved';
    IF FOUND THEN
        DELETE FROM storage_quota_reservations r WHERE r.operation_key = generation_key;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER close_storage_quota_generation AFTER UPDATE OF status ON generation_tasks
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('succeeded', 'failed', 'canceled', 'expired'))
    EXECUTE FUNCTION close_storage_quota_generation();
