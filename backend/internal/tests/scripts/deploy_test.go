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
				e.set("health", "backend healthy\nagent healthy\nplugin-runner healthy\n")
			}
			// 未就绪时立即失败，避免等待部署脚本的三分钟超时。
			if err := os.WriteFile(filepath.Join(e.bin, "sleep"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command("bash", "../../../../scripts/deploy.sh", "--dir", e.root, "--tag", "1.0.0", "--port", "18080")
			cmd.Env = []string{"PATH=" + e.bin + ":" + os.Getenv("PATH"), "FAKE_DIR=" + e.fake, "HOME=" + e.root}
			out, err := cmd.CombinedOutput()
			if err != nil || !strings.Contains(string(out), "部署完成：http://localhost:18080") {
				t.Fatalf("部署 %s 失败 %v\n%s", layout, err, out)
			}
		})
	}
}
