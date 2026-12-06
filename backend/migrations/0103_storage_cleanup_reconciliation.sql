CREATE TABLE storage_reconciliation_scans (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    storage_id bigint NOT NULL,
    config_version integer NOT NULL,
    actor_id bigint NOT NULL,
    direction text NOT NULL CHECK (direction IN ('remote','registered')),
    scan_cursor text NOT NULL,
    next_cursor text NOT NULL,
    checked integer NOT NULL,
    version_status text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE storage_reconciliation_findings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    storage_id bigint NOT NULL,
    object_key text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('orphan','missing','size_mismatch','versioning','visibility_unknown')),
    asset_id bigint NOT NULL DEFAULT 0,
    user_id bigint NOT NULL DEFAULT 0,
    byte_size bigint NOT NULL DEFAULT 0,
    detail text NOT NULL DEFAULT '',
    first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sightings integer NOT NULL DEFAULT 1,
    scan_id bigint NOT NULL CONSTRAINT fk_storage_reconciliation_findings_scan REFERENCES storage_reconciliation_scans(id),
    resolved_at timestamptz,
    reviewed_at timestamptz,
    reviewed_by bigint,
    review_note text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX storage_reconciliation_findings_storage_id_object_key_kind_key ON storage_reconciliation_findings (storage_id, object_key, kind);
CREATE INDEX storage_reconciliation_findings_storage ON storage_reconciliation_findings(storage_id,id DESC);
CREATE INDEX storage_reconciliation_findings_user ON storage_reconciliation_findings(user_id,id DESC) WHERE user_id > 0;

CREATE TABLE storage_reconciliation_reviews (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    finding_id bigint NOT NULL CONSTRAINT fk_storage_reconciliation_reviews_finding REFERENCES storage_reconciliation_findings(id),
    scan_id bigint NOT NULL CONSTRAINT fk_storage_reconciliation_reviews_scan REFERENCES storage_reconciliation_scans(id),
    actor_id bigint NOT NULL,
    note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
