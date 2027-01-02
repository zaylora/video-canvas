package scripts_test

import (
	"slices"
	"strings"
	"testing"
)

// .env 中持续启用 updater 时，隐式 up 会把正在执行 update.sh 的容器一并重建。
func TestUpdate_ActiveUpdaterProfile(t *testing.T) {
	const current = "compose up -d backend agent plugin-runner postgres redis searxng"
	for _, tc := range []struct {
		name, state string
		exit        int
		commands    []string
	}{
		{"升级", "succeeded", 0, []string{current}},
		{"升级失败后回退", "failed_rolled_back", 1, []string{current, current + " web"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			e.fetchCompose("unified")
			e.set("services", "backend\nagent\nplugin-runner\npostgres\nredis\nupdater\nsearxng\n")
			e.set("health", unifiedHealth+"searxng\nupdater\nweb\n")
			if tc.exit != 0 {
				e.set("fail_unified", "1")
				e.set("health_json", `{"version":"v1.0.0"}`)
			}
			out, code, status := e.run("--tag", "1.1.0", "--keep-orphans", "--timeout", "0")
			if status["state"] != tc.state || code != tc.exit {
				t.Fatalf("预期 %s，实际 %d %v\n%s", tc.state, code, status, out)
			}
			var commands []string
			for _, line := range strings.Split(e.calls(), "\n") {
				if strings.HasPrefix(line, "compose up ") {
					commands = append(commands, line)
				}
			}
			if !slices.Equal(commands, tc.commands) {
				t.Fatalf("应按各版本配置重建，保留正在运行的 updater：期望 %v，实际 %v", tc.commands, commands)
			}
		})
	}
}
