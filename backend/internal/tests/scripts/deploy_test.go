package scripts_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// 部署最新版本或固定旧版本时都要按目标配置判断就绪，不依赖另一个版本的入口。
func TestDeploy_MatchesComposeEntry(t *testing.T) {
	for _, layout := range []string{"legacy", "unified"} {
		t.Run(layout, func(t *testing.T) {
			e := newEnv(t)
			if err := os.Remove(filepath.Join(e.root, ".env")); err != nil {
				t.Fatal(err)
			}
			e.fetchCompose(layout)
			if layout == "unified" {
				e.set("running", "backend\nagent\nplugin-runner\npostgres\nredis\n")
				e.set("health", unifiedHealth)
			}
			out, err := e.deploy("--tag", "1.0.0", "--port", "18080")
			if err != nil || !strings.Contains(out, "部署完成：http://localhost:18080") {
				t.Fatalf("部署 %s 失败 %v\n%s", layout, err, out)
			}
		})
	}
}

// 旧目录再次运行安装命令时，不能给固定在旧版本的镜像换上新版服务定义。
func TestDeploy_ExistingInstallation(t *testing.T) {
	for _, tc := range []struct {
		name     string
		args     []string
		conflict bool
	}{
		{"未指定版本时沿用原部署", nil, false},
		{"指定另一版本时提示改用升级脚本", []string{"--tag", "1.1.0"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			e.fetchCompose("unified")
			before := mustRead(t, filepath.Join(e.root, ".env"))
			out, err := e.deploy(tc.args...)
			if tc.conflict {
				if err == nil || !strings.Contains(out, "update.sh") || strings.Contains(e.calls(), "compose pull") {
					t.Fatalf("不能跨版本直接覆盖部署：%v %s", err, out)
				}
			} else if err != nil || !strings.Contains(out, "部署完成") {
				t.Fatalf("应可离线确定已部署版本：%v %s", err, out)
			}
			if got := mustRead(t, filepath.Join(e.root, "docker-compose.yml")); got != "legacy\n" || mustRead(t, filepath.Join(e.root, ".env")) != before {
				t.Fatal("原来的版本、密钥和 Compose 必须保持一致")
			}
		})
	}
}

func (e *env) deploy(args ...string) (string, error) {
	e.t.Helper()
	if err := os.WriteFile(filepath.Join(e.bin, "sleep"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		e.t.Fatal(err)
	}
	cmd := exec.Command("bash", append([]string{"../../../../scripts/deploy.sh", "--dir", e.root}, args...)...)
	cmd.Env = []string{"PATH=" + e.bin + ":" + os.Getenv("PATH"), "FAKE_DIR=" + e.fake, "HOME=" + e.root}
	cmd.Env = append(cmd.Env, e.exported...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// Compose 默认不列出已退出的容器，剩余服务都健康也不能判为成功。
func TestDeploy_MissingAgent(t *testing.T) {
	e := newEnv(t)
	if err := os.Remove(filepath.Join(e.root, ".env")); err != nil {
		t.Fatal(err)
	}
	e.fetchCompose("unified")
	e.set("running", "backend\nplugin-runner\npostgres\nredis\n")
	e.set("health", "backend healthy\nplugin-runner healthy\npostgres healthy\nredis healthy\n")
	if out, err := e.deploy("--tag", "1.1.0"); err == nil || strings.Contains(out, "部署完成") {
		t.Fatalf("Agent 不在运行列表时不能报告部署成功：%s", out)
	}
}
