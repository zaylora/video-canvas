ALTER TABLE storage_configs ADD COLUMN budget_bytes bigint NOT NULL DEFAULT 0 CHECK (budget_bytes >= 0);
