package scripts_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestStartLocalSecret 启动临时前后端，验证本机主密钥只传给后端，且不覆盖显式环境配置。
func TestStartLocalSecret(t *testing.T) {
	script, err := os.ReadFile("../../../../scripts/start.sh")
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct{ name, file, env, want string }{
		{"本地文件", "from-file\r\n", "", "from-file"},
		{"环境优先", "from-file", "from-env", "from-env"},
		{"未配置仍能启动并提醒", "", "", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			root := t.TempDir()
			write := func(name, value string, mode os.FileMode) {
				t.Helper()
				path := filepath.Join(root, name)
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(value), mode); err != nil {
					t.Fatal(err)
				}
			}
			write("scripts/start.sh", string(script), 0o700)
			write("fake/go", "#!/bin/sh\nexit 0\n", 0o700)
			write("web/node_modules/.keep", "", 0o600)
			write("backend/configs/config.local.yaml", "", 0o600)
			if test.file != "" {
				write("backend/.ai-secret-key.local", test.file, 0o600)
			}
			write("backend/bin/server", "#!/bin/sh\nprintf %s \"$APP_AI_SECRET_KEY\" > ../server-result\nwhile [ ! -f ../web-result ]; do sleep 0.05; done\n", 0o700)
			write("fake/bun", "#!/bin/sh\nprintf %s \"$APP_AI_SECRET_KEY\" > ../web-result\nwhile [ ! -f ../server-result ]; do sleep 0.05; done\n", 0o700)
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "bash", "scripts/start.sh")
			cmd.Dir = root
			cmd.Env = []string{"PATH=" + filepath.Join(root, "fake") + ":" + os.Getenv("PATH"), "APP_AI_SECRET_KEY=" + test.env}
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatal(err)
			}
			for file, want := range map[string]string{"server-result": test.want, "web-result": ""} {
				got, err := os.ReadFile(filepath.Join(root, file))
				if err != nil || string(got) != want {
					t.Errorf("%s 进程收到的主密钥不符合预期", file)
				}
			}
			if strings.Contains(string(out), "from-") {
				t.Error("启动输出不得包含主密钥")
			}
			if test.want == "" && !strings.Contains(string(out), "APP_AI_SECRET_KEY") {
				t.Error("缺失主密钥时应给出设置提示")
			}
		})
	}
}
