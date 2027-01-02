package scripts_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 命令行指定的版本必须实际用于 Compose，包括第一次部署和预配密钥但未指定版本的目录。
func TestDeploy_ResolvesImageTag(t *testing.T) {
	for _, tc := range []struct{ name, dotenv string }{
		{"首次安装", ""},
		{"预配环境文件", "POSTGRES_USER=postgres"},
		{"空的版本字段", "POSTGRES_USER=postgres\nIMAGE_TAG=\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			for _, f := range []string{".env", "docker-compose.yml"} {
				if err := os.Remove(filepath.Join(e.root, f)); err != nil {
					t.Fatal(err)
				}
			}
			if tc.dotenv != "" {
				if err := os.WriteFile(filepath.Join(e.root, ".env"), []byte(tc.dotenv), 0o600); err != nil {
					t.Fatal(err)
				}
			} else {
				e.exported = []string{"IMAGE_TAG=latest"}
			}
			e.fetchCompose("unified")
			out, err := e.deploy("--tag", "1.1.0")
			if err != nil {
				t.Fatalf("部署失败：%v %s", err, out)
			}
			tags := mustRead(t, filepath.Join(e.fake, "resolved_tags"))
			if tags != "pull 1.1.0\nup 1.1.0\n" || e.envValue("IMAGE_TAG") != "1.1.0" {
				t.Fatalf("配置与实际部署版本应一致，实际 %q, .env 版本 %q", tags, e.envValue("IMAGE_TAG"))
			}
			if tc.dotenv != "" && !strings.HasPrefix(mustRead(t, filepath.Join(e.root, ".env")), "POSTGRES_USER=postgres\n") {
				t.Fatal("已有配置被意外改动")
			}
		})
	}
}

// shell 导出的 IMAGE_TAG 优先级高于 .env，不能让它覆盖升级脚本在回退时写回的版本。
func TestUpdate_ExportedImageTagRollback(t *testing.T) {
	e := newEnv(t)
	e.exported = []string{"IMAGE_TAG=1.1.0"}
	e.fetchCompose("unified")
	e.set("fail_unified", "1")
	e.set("health_json", `{"version":"v1.0.0"}`)
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "0")
	tags := mustRead(t, filepath.Join(e.fake, "resolved_tags"))
	if code != 1 || st["state"] != "failed_rolled_back" || tags != "pull 1.1.0\nup 1.1.0\nup 1.0.0\n" {
		t.Fatalf("回退必须真正使用原镜像版本：%q\n%s", tags, out)
	}
}

// 用户手写的 .env 可以使用引号。保留原值的同时，回退健康检查按解析后的版本匹配。
func TestUpdate_QuotedTagRollback(t *testing.T) {
	e := newEnv(t)
	path := filepath.Join(e.root, ".env")
	before := strings.Replace(mustRead(t, path), "IMAGE_TAG=1.0.0", "IMAGE_TAG=\"1.0.0\"", 1)
	if err := os.WriteFile(path, []byte(before), 0o600); err != nil {
		t.Fatal(err)
	}
	e.fetchCompose("unified")
	e.set("fail_unified", "1")
	e.set("health_json", `{"version":"v1.0.0"}`)
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "0")
	if code != 1 || st["state"] != "failed_rolled_back" || mustRead(t, path) != before {
		t.Fatalf("带引号的原版本应恢复成功：%v\n%s", st, out)
	}
}
