package migration_test

import (
	"context"
	"strings"
	"testing"
	"testing/fstest"

	"video-canvas/internal/migration"
	"video-canvas/migrations"
)

const (
	previousUploadArchive = "0098_ai_plugin_upload_archives.sql"
	currentUploadArchive  = "0100_ai_plugin_upload_archives.sql"
)

// 使用真实 SQL 验证两条历史可以升级，不改写旧记录或已有的上传归档。
func TestPluginArchiveMigration(t *testing.T) {
	for _, history := range []string{"fresh", "market", "takeover"} {
		t.Run(history, func(t *testing.T) {
			db := connect(t, newSchema(t))
			if history != "fresh" {
				before := archiveHistory(t, history)
				if err := run(t, db, opts(before)); err != nil {
					t.Fatal(err)
				}
			}
			if history == "takeover" {
				if err := db.Exec(`INSERT INTO ai_plugin_upload_archives VALUES (7,'sample','{}',now())`).Error; err != nil {
					t.Fatal(err)
				}
			}
			runReal(t, db)
			runReal(t, db)
			for _, table := range []string{"ai_plugin_upload_archives", "product_plugins", "plugin_market_identity"} {
				if !hasTable(t, db, table) {
					t.Fatalf("缺少表 %s", table)
				}
			}
			if history != "takeover" {
				return
			}
			var count int
			if err := db.Raw(`SELECT count(*) FROM ai_plugin_upload_archives WHERE id=7 AND plugin_key='sample'`).Scan(&count).Error; err != nil || count != 1 {
				t.Fatalf("升级未保留归档 count=%d err=%v", count, err)
			}
			records := strings.Join(applied(t, db), ",")
			if !strings.Contains(records, previousUploadArchive) || strings.Contains(records, currentUploadArchive) {
				t.Fatal("旧迁移记录被改写或重复执行")
			}
			status, err := migration.Status(context.Background(), db, migrations.FS)
			if err != nil {
				t.Fatal(err)
			}
			for _, row := range status {
				if row.Modified || row.Unknown || !row.Applied {
					t.Fatalf("错误迁移状态 %v", row)
				}
			}
		})
	}
}

func archiveHistory(t *testing.T, history string) fstest.MapFS {
	t.Helper()
	before := fstest.MapFS{}
	entries, err := migrations.FS.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		// 归档分支从 0097 分出，商城分支包含正式的 0098 和 0099。
		if name >= "0100" || (history == "takeover" && name >= "0098") {
			continue
		}
		data, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		before[name] = &fstest.MapFile{Data: data}
	}
	if history == "takeover" {
		data, err := migrations.FS.ReadFile(currentUploadArchive)
		if err != nil {
			t.Fatal(err)
		}
		before[previousUploadArchive] = &fstest.MapFile{Data: data}
	}
	return before
}

// 重编号只承认原文件的校验和。两个名字同时存在时不自动合并。
func TestPluginArchiveMigrationRejectsDrift(t *testing.T) {
	for _, collision := range []bool{false, true} {
		db := connect(t, newSchema(t))
		before := files(map[string]string{"0001_baseline.sql": baselineSQL, previousUploadArchive: "CREATE TABLE example (v INT)"})
		if err := run(t, db, opts(before)); err != nil {
			t.Fatal(err)
		}
		after := files(map[string]string{"0001_baseline.sql": baselineSQL, currentUploadArchive: "CREATE TABLE example (v BIGINT)"})
		expected := "checksum"
		if collision {
			if err := db.Exec(`INSERT INTO schema_migrations (filename, checksum, app_version, duration_ms)
                 SELECT ?,checksum,app_version,duration_ms FROM schema_migrations WHERE filename=?`, currentUploadArchive, previousUploadArchive).Error; err != nil {
				t.Fatal(err)
			}
			expected = "同时记录"
		}
		if err := run(t, db, opts(after)); err == nil || !strings.Contains(err.Error(), expected) {
			t.Fatalf("应拒绝 %s，得到 %v", expected, err)
		}
	}
}
