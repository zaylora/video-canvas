package scripts_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 旧版的 latest 和统一镜像的 latest 指向不同仓库。已释放旧端口后，启动失败仍须恢复 web。
func TestUpdate_LatestMigrationRollback(t *testing.T) {
	for _, pinned := range []string{"IMAGE_TAG=latest\n", ""} {
		t.Run(pinned+"旧版", func(t *testing.T) {
			e := newEnv(t)
			envFile := filepath.Join(e.root, ".env")
			before := strings.Replace(mustRead(t, envFile), "IMAGE_TAG=1.0.0\n", pinned, 1)
			if err := os.WriteFile(envFile, []byte(before), 0o600); err != nil {
				t.Fatal(err)
			}
			e.fetchCompose("unified")
			e.set("fail_unified", "1")
			e.set("health_json", `{"version":"v1.0.0"}`)
			out, code, st := e.run("--tag", "latest", "--timeout", "0")
			calls := e.calls()
			if code == 0 || st["state"] != "failed_rolled_back" || !strings.Contains(calls, "rm -sf web") ||
				strings.Count(calls, "compose up -d") != 2 || !strings.Contains(calls, "postgres redis web\n") ||
				mustRead(t, envFile) != before || mustRead(t, filepath.Join(e.root, "docker-compose.yml")) != "legacy\n" {
				t.Fatalf("应恢复旧 Compose 并启动独立 web：%v\n%s\n%s", st, out, calls)
			}
		})
	}
}

// 同一个仓库的 latest 被重新拉取后，不能把再次启动同一镜像称作成功回退。
func TestUpdate_LatestWithoutMigration(t *testing.T) {
	e := newEnv(t)
	if err := os.WriteFile(filepath.Join(e.root, "docker-compose.yml"), []byte("unified\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(e.root, ".env")
	if err := os.WriteFile(path, []byte(strings.Replace(mustRead(t, path), "IMAGE_TAG=1.0.0", "IMAGE_TAG=latest", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	e.set("fail_unified", "1")
	out, code, st := e.run("--tag", "latest", "--timeout", "0")
	if code == 0 || st["state"] != "failed" || strings.Count(e.calls(), "compose up -d") != 1 {
		t.Fatalf("同一仓库同一标签不能声称已回退：%s", out)
	}
}
