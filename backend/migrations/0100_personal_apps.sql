-- 保留既有插件的实例分发范围，不为任何账号自动添加应用。
ALTER TABLE product_plugins ADD COLUMN personal boolean NOT NULL DEFAULT false;

CREATE TABLE personal_apps (
    user_id bigint NOT NULL,
    plugin_id text NOT NULL,
    digest text NOT NULL,
    PRIMARY KEY (user_id, plugin_id)
);
CREATE INDEX idx_personal_apps_plugin_id ON personal_apps (plugin_id);
