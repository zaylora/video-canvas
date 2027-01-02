package scripts_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// update.sh 是升级和回退的唯一入口，出错时直接影响线上数据，所以用一个假的 docker 命令把它整条流程跑一遍：
// 假 docker 记下每次调用，按测试设定的文件决定拉镜像、备份、健康检查的结果，不需要 Docker 环境。

const fakeDocker = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/calls.log"
rc() { cat "$FAKE_DIR/$1" 2>/dev/null || echo "${2:-0}"; }
case "$1" in
  info) exit 0 ;;
  compose)
    shift
    if [ "$1" = pull ] || [ "$1" = up ]; then
      pinned="$(sed -n 's/^IMAGE_TAG=//p' .env | tail -n 1)"
      echo "$1 ${IMAGE_TAG-${pinned:-latest}}" >> "$FAKE_DIR/resolved_tags"
    fi
    case "$1" in
      version) exit 0 ;;
      --profile)
        [ "$*" = "--profile updater config --images" ] || exit 1
        cat "$FAKE_DIR/refs" || exit 1 ;;
      config)
        [ "$*" = "config --services" ] || exit 1
        cat "$FAKE_DIR/services"
        if grep -q '^legacy' docker-compose.yml; then echo web; fi ;;
      pull) exit "$(rc pull_rc)" ;;
      ps)
        case "$*" in
          *--format*) cat "$FAKE_DIR/health" ;;
          *"--status running --services"*) cat "$FAKE_DIR/running" ;;
          *) echo ps ;;
        esac ;;
      exec)
        case "$*" in
          *pg_dump*) printf 'PGDMP-fake-dump' ;;
          *wget*)
            if grep -q '^compose up ' "$FAKE_DIR/calls.log"; then cat "$FAKE_DIR/health_json"
            else cat "$FAKE_DIR/previous_health"; fi ;;
        esac ;;
      run)
        code="$(rc agent_rc)"
        [ "$code" = 0 ] && cat "$FAKE_DIR/agent_dump"
        exit "$code" ;;
      up)
        if [ "$(rc fail_unified)" = 1 ] && grep -q '^unified' docker-compose.yml; then exit 1; fi
        exit 0 ;;
      logs) cat "$FAKE_DIR/logs_${@: -1}" 2>/dev/null || true ;;
    esac ;;
  image)
    case "$2" in
      ls) cat "$FAKE_DIR/images" 2>/dev/null || true ;;
      inspect)
        awk -v ref="${@: -1}" '$1 ":" $2 == ref {print $3}' "$FAKE_DIR/images" ;;
      rm) exit "$(rc rm_rc)" ;;
    esac ;;
  container)
    case "$2" in
      ls) cat "$FAKE_DIR/containers" || exit 1; exit "$(rc ls_rc)" ;;
      inspect)
        id="${@: -1}"
        cat "$FAKE_DIR/container_image_$id" || exit 1 ;;
    esac ;;
esac
exit 0
`

const unifiedHealth = "backend healthy\nagent healthy\nplugin-runner healthy\npostgres healthy\nredis healthy\n"

const sqliteDump = "SQLite format 3\x00fake-agent-data"

type env struct {
	t        *testing.T
	root     string // 部署目录
	fake     string // 假 docker 的状态目录
	bin      string
	exported []string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	e := &env{t: t, root: t.TempDir(), fake: t.TempDir(), bin: t.TempDir()}
	write := func(path, content string, mode os.FileMode) {
		if err := os.WriteFile(path, []byte(content), mode); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(e.bin, "docker"), fakeDocker, 0o755)
	write(filepath.Join(e.bin, "curl"), "#!/bin/sh\nexit 22\n", 0o755) // 取不到新版 compose 文件：沿用本地的
	envFile := "IMAGE_TAG=1.0.0\nPOSTGRES_USER=postgres\nPOSTGRES_DB=video_canvas\nAGENT_SERVICE_TOKEN=" + strings.Repeat("a", 64) + "\n"
	write(filepath.Join(e.root, ".env"), envFile, 0o644)
	write(filepath.Join(e.root, "docker-compose.yml"), "legacy\n", 0o644)
	e.set("services", "backend\nagent\nplugin-runner\npostgres\nredis\n")
	e.set("health", unifiedHealth+"web\n")
	e.set("running", "backend\nweb\nagent\nplugin-runner\npostgres\nredis\n")
	e.set("containers", "")
	e.set("refs", "ghcr.io/team/video-canvas-backend:1.1.0\npostgres:16-alpine\n")
	e.set("previous_health", `{"version":"v1.0.0"}`)
	e.set("health_json", `{"status":"ok","version":"v1.1.0"}`)
	e.set("agent_dump", sqliteDump)
	return e
}

func (e *env) set(name, content string) {
	e.t.Helper()
	if err := os.WriteFile(filepath.Join(e.fake, name), []byte(content), 0o644); err != nil {
		e.t.Fatal(err)
	}
}

// run 执行 update.sh，返回合并的输出、退出码和状态文件的内容。
func (e *env) run(args ...string) (string, int, map[string]string) {
	e.t.Helper()
	script, _ := filepath.Abs("../../../../scripts/update.sh")
	status := filepath.Join(e.root, "status.json")
	cmd := exec.Command("bash", append([]string{script, "--dir", e.root, "--status-file", status}, args...)...)
	cmd.Env = []string{"PATH=" + e.bin + ":" + os.Getenv("PATH"), "FAKE_DIR=" + e.fake, "HOME=" + e.root}
	cmd.Env = append(cmd.Env, e.exported...)
	out, err := cmd.CombinedOutput()
	code := 0
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		code = ee.ExitCode()
	} else if err != nil {
		e.t.Fatal(err)
	}
	st := map[string]string{}
	if b, err := os.ReadFile(status); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return string(out), code, st
}

func (e *env) calls() string {
	b, _ := os.ReadFile(filepath.Join(e.fake, "calls.log"))
	return string(b)
}

func (e *env) imageRemovals() []string {
	var out []string
	for _, line := range strings.Split(e.calls(), "\n") {
		if strings.HasPrefix(line, "image rm ") {
			out = append(out, line)
		}
	}
	return out
}

func (e *env) backups(pattern string) []string {
	m, _ := filepath.Glob(filepath.Join(e.root, "backups", pattern))
	return m
}

func (e *env) envValue(key string) string {
	b, _ := os.ReadFile(filepath.Join(e.root, ".env"))
	for _, l := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(l, key+"="); ok {
			return v
		}
	}
	return ""
}

func TestUpdate_BacksUpAgentDataOnline(t *testing.T) {
	e := newEnv(t)
	out, code, st := e.run("--tag", "1.1.0")
	if code != 0 || st["state"] != "succeeded" {
		t.Fatalf("应成功：%d %v\n%s", code, st, out)
	}
	dump := e.backups("pre-1.1.0-*.dump")
	agent := e.backups("pre-1.1.0-*.agent.sqlite")
	if len(dump) != 1 || len(agent) != 1 {
		t.Fatalf("数据库和 Agent 数据各一份备份：%v %v\n%s", dump, agent, out)
	}
	if b, _ := os.ReadFile(agent[0]); string(b) != sqliteDump {
		t.Errorf("备份内容应原样落盘：%q", b)
	}
	if len(e.backups(".agent-backup.tmp")) != 0 {
		t.Error("不能留下临时文件")
	}
	calls := e.calls()
	// 用目标版本的镜像起一次性容器备份：服务在不在运行都行；必须在重建（up）之前
	runAt, upAt := strings.Index(calls, "compose run --rm --no-deps -T --entrypoint sh agent"), strings.Index(calls, "compose up")
	if runAt < 0 || upAt < 0 || runAt > upAt {
		t.Errorf("Agent 备份应在重建之前：\n%s", calls)
	}
	if !strings.Contains(calls, "node dist/backup-cli.js") {
		t.Errorf("应调用镜像里的备份命令：\n%s", calls)
	}
}

func TestUpdate_NoBackupFlagSkipsBothBackups(t *testing.T) {
	e := newEnv(t)
	if _, code, _ := e.run("--tag", "1.1.0", "--no-backup"); code != 0 || strings.Contains(e.calls(), "compose run") || len(e.backups("*")) != 0 {
		t.Errorf("--no-backup 什么都不备份：\n%s", e.calls())
	}
}

// 从没有独立 Agent 服务的旧版本升上来：.env 里还没有服务令牌，update.sh 要生成，否则 backend 启用 Agent 时拒绝启动。
func TestUpdate_GeneratesAgentTokenWhenMissing(t *testing.T) {
	for name, envLine := range map[string]string{"没有这一项": "", "太短": "AGENT_SERVICE_TOKEN=short\n"} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			raw, _ := os.ReadFile(filepath.Join(e.root, ".env"))
			stripped := regexp.MustCompile(`(?m)^AGENT_SERVICE_TOKEN=.*\n`).ReplaceAllString(string(raw), "")
			if err := os.WriteFile(filepath.Join(e.root, ".env"), []byte(stripped+envLine+"APP_AGENT_RUNTIME=http\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			if out, code, _ := e.run("--tag", "1.1.0"); code != 0 {
				t.Fatalf("应成功：%s", out)
			}
			tok := e.envValue("AGENT_SERVICE_TOKEN")
			if len(tok) < 32 {
				t.Errorf("应生成至少 32 个字符的令牌：%q", tok)
			}
			if got := strings.Count(mustRead(t, filepath.Join(e.root, ".env")), "AGENT_SERVICE_TOKEN="); got != 1 {
				t.Errorf(".env 里只该有一行令牌：%d", got)
			}
		})
	}
}

// 已有合格的令牌就不动：backend 和 agent 两边都靠它，换掉会让正在运行的服务和新配置对不上。
func TestUpdate_KeepsExistingAgentToken(t *testing.T) {
	e := newEnv(t)
	before := e.envValue("AGENT_SERVICE_TOKEN")
	if out, code, _ := e.run("--tag", "1.1.0"); code != 0 {
		t.Fatalf("%s", out)
	}
	if got := e.envValue("AGENT_SERVICE_TOKEN"); got != before {
		t.Errorf("已有的令牌不能被改：%q → %q", before, got)
	}
}

func mustRead(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestUpdate_FirstEnableHasNoAgentDataYet(t *testing.T) {
	e := newEnv(t)
	e.set("agent_rc", "3") // 卷里还没有数据库
	out, code, st := e.run("--tag", "1.1.0")
	if code != 0 || st["state"] != "succeeded" {
		t.Fatalf("第一次启用不该被备份卡住：%d %v\n%s", code, st, out)
	}
	if len(e.backups("*.agent.sqlite")) != 0 || len(e.backups("pre-1.1.0-*.dump")) != 1 {
		t.Errorf("只有数据库的备份：%v", e.backups("*"))
	}
	if !strings.Contains(out, "还没有数据") {
		t.Errorf("要说明为什么没备份：\n%s", out)
	}
}

func TestUpdate_AgentBackupFailureAbortsBeforeTouchingServices(t *testing.T) {
	for name, set := range map[string]func(e *env){
		"备份命令失败":      func(e *env) { e.set("agent_rc", "1") },
		"备份是空文件":      func(e *env) { e.set("agent_dump", "") },
		"备份不是 SQLite": func(e *env) { e.set("agent_dump", "<html>oops</html>") },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			set(e)
			out, code, st := e.run("--tag", "1.1.0")
			if code == 0 || st["state"] != "failed" {
				t.Fatalf("应中止：%d %v\n%s", code, st, out)
			}
			if strings.Contains(e.calls(), "compose up") {
				t.Errorf("备份失败不能重建服务：\n%s", e.calls())
			}
			if got := e.envValue("IMAGE_TAG"); got != "1.0.0" {
				t.Errorf("IMAGE_TAG 应退回更新前的版本：%q", got)
			}
			if len(e.backups("*.agent.sqlite")) != 0 || len(e.backups(".agent-backup.tmp")) != 0 {
				t.Errorf("不能留下坏备份：%v", e.backups("*"))
			}
			if !strings.Contains(st["message"], "备份 Agent 数据失败") {
				t.Errorf("要说清楚原因：%q", st["message"])
			}
		})
	}
}

func TestUpdate_KeepsOnlyTheNewestBackupsOfEachKind(t *testing.T) {
	e := newEnv(t)
	if err := os.MkdirAll(filepath.Join(e.root, "backups"), 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 4; i++ {
		for _, ext := range []string{"dump", "agent.sqlite"} {
			f := filepath.Join(e.root, "backups", fmt.Sprintf("pre-0.%d.0-20260101000000.%s", i, ext))
			if err := os.WriteFile(f, []byte("old"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	if out, code, _ := e.run("--tag", "1.1.0", "--keep-backups", "3"); code != 0 {
		t.Fatalf("%s", out)
	}
	for _, pat := range []string{"*.dump", "*.agent.sqlite"} {
		got := e.backups(pat)
		if len(got) != 3 {
			t.Errorf("%s 应只留最近 3 份：%v", pat, got)
		}
		for _, g := range got {
			if strings.Contains(g, "pre-0.1.0") || strings.Contains(g, "pre-0.2.0") {
				t.Errorf("最旧的应被清掉：%s", g)
			}
		}
	}
}

const projectImages = `ghcr.io/team/video-canvas-backend 1.0.0 sha256:previous
ghcr.io/team/video-canvas-backend 1.1.0 sha256:current
ghcr.io/team/video-canvas-backend 0.9.0 sha256:old
ghcr.io/team/video-canvas-backend v0.10.0 sha256:newer
ghcr.io/team/video-canvas-backend 0.10.0 sha256:newer
ghcr.io/team/video-canvas-backend 0.8.0 sha256:inuse
ghcr.io/team/video-canvas-backend 1.2.0 sha256:future
ghcr.io/team/video-canvas-backend latest sha256:current
ghcr.io/team/video-canvas-backend 0.7.0-rc.1 sha256:rc
ghcr.io/team/video-canvas-web 0.1.0 sha256:other
mirror/team/video-canvas-backend 0.1.0 sha256:other
mirror/team/video-canvas-backend 0.2.0 sha256:other
mirror/team/video-canvas-backend 0.3.0 sha256:other
postgres 14.0.0 sha256:postgres
`

func TestUpdate_CleansUnusedOldProjectImages(t *testing.T) {
	for _, tc := range []struct {
		name  string
		flags []string
		want  []string
	}{
		{"默认", nil, []string{"0.10.0", "v0.10.0", "0.9.0"}},
		{"按不同版本计数", []string{"--keep-images", "3"}, []string{"0.9.0"}},
		{"跳过", []string{"--no-prune"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			e.set("images", projectImages)
			e.set("containers", "stopped\n")
			e.set("container_image_stopped", "sha256:inuse")
			args := append([]string{"--tag", "1.1.0", "--no-backup"}, tc.flags...)
			if out, code, st := e.run(args...); code != 0 || st["state"] != "succeeded" {
				t.Fatalf("升级失败 %d %v\n%s", code, st, out)
			}
			var want []string
			for _, tag := range tc.want {
				want = append(want, "image rm --no-prune ghcr.io/team/video-canvas-backend:"+tag)
			}
			got := e.imageRemovals()
			slices.Sort(want)
			slices.Sort(got)
			if !slices.Equal(got, want) || strings.Contains(e.calls(), "image prune") {
				t.Fatalf("预期仅删除 %v，实际调用\n%s", want, e.calls())
			}
		})
	}
}

func TestUpdate_PruneSettings(t *testing.T) {
	e := newEnv(t)
	e.set("images", projectImages)
	for _, value := range []string{"0", "1", "-1", "many"} {
		if _, code, _ := e.run("--tag", "1.1.0", "--keep-images", value); code != 2 || e.calls() != "" {
			t.Fatalf("无效保留数 %s 不应执行 Docker 命令", value)
		}
	}
	path := filepath.Join(e.root, ".env")
	if err := os.WriteFile(path, []byte(mustRead(t, path)+"UPDATE_PRUNE_OLD_IMAGES=false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if out, code, _ := e.run("--tag", "1.1.0"); code != 0 || strings.Contains(e.calls(), "image ls") {
		t.Fatalf("关闭清理后仍应能升级，跳过清理 %s\n%s", out, e.calls())
	}
}

func TestUpdate_UnsafeCleanupIsSkipped(t *testing.T) {
	for _, tc := range []struct{ key, value string }{
		{"containers", "unknown\n"}, {"ls_rc", "1"}, {"running", "web\nbackend\n"}, {"refs", ""}, {"previous_health", "{}"},
		{"previous_health", `{"version":"0.9.0"}`},
	} {
		t.Run(tc.key, func(t *testing.T) {
			e := newEnv(t)
			e.set("images", projectImages)
			e.set(tc.key, tc.value)
			out, code, st := e.run("--tag", "1.1.0", "--prune")
			if code != 0 || st["state"] != "succeeded" || len(e.imageRemovals()) != 0 {
				t.Fatalf("状态不明时应略过清理，升级仍成功 %d %v\n%s\n%s", code, st, out, e.calls())
			}
		})
	}
}

func TestUpdate_ImageRemovalFailureDoesNotFailUpgrade(t *testing.T) {
	e := newEnv(t)
	e.set("images", projectImages)
	e.set("rm_rc", "1")
	out, code, st := e.run("--tag", "1.1.0")
	if code != 0 || st["state"] != "succeeded" || len(e.imageRemovals()) == 0 || !strings.Contains(out, "无法清理") {
		t.Fatalf("清理失败应提示并继续 %d %v\n%s", code, st, out)
	}
}

func TestUpdate_DowngradeRetainsImagesAndLatestBackup(t *testing.T) {
	e := newEnv(t)
	e.set("images", projectImages)
	e.set("health_json", `{"version":"v0.9.0"}`)
	if err := os.MkdirAll(filepath.Join(e.root, "backups"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, ext := range []string{"dump", "agent.sqlite"} {
		if err := os.WriteFile(filepath.Join(e.root, "backups", "pre-1.0.0-20260101000000."+ext), []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	out, code, _ := e.run("--tag", "0.9.0", "--keep-backups", "1")
	if code != 0 || len(e.imageRemovals()) != 0 || len(e.backups("pre-0.9.0-*")) != 2 || len(e.backups("pre-1.0.0-*")) != 0 {
		t.Fatalf("回退需保留本次备份和全部镜像 %v\n%s\n%s", e.backups("*"), out, e.calls())
	}
}

// 新版本起不来、退回旧版本后 agent 因为「数据已被新版本升级」拒绝启动：不能假装回退成功，要指到 Agent 的备份。
func TestUpdate_RollbackExplainsAgentDataNewerThanOldImage(t *testing.T) {
	e := newEnv(t)
	e.set("images", projectImages)
	e.set("health", "backend healthy\nagent starting\nweb\n") // 一直不就绪
	e.set("logs_agent", `{"msg":"数据库的版本 4 比当前代码（最新是 3）新：可能回退了镜像。请换回新版镜像，或从升级前的备份恢复 agent_data 卷"}`)
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "1")
	if code == 0 || st["state"] != "failed_needs_attention" || len(e.imageRemovals()) != 0 {
		t.Fatalf("应报需要人工处理：%d %v\n%s", code, st, out)
	}
	agent := e.backups("pre-1.1.0-*.agent.sqlite")
	if len(agent) != 1 {
		t.Fatalf("应保留一份 Agent 备份：%v", agent)
	}
	// Git Bash 将 Windows 盘符路径转换成 /e/...；比较完整路径时统一到脚本使用的格式。
	backupPath := filepath.ToSlash(agent[0])
	if volume := filepath.VolumeName(agent[0]); len(volume) == 2 && volume[1] == ':' {
		backupPath = "/" + strings.ToLower(volume[:1]) + strings.TrimPrefix(backupPath, volume)
	}
	if !strings.Contains(st["message"], backupPath) || !strings.Contains(st["message"], "agent 拒绝启动") {
		t.Errorf("要指到 Agent 备份：%q（备份 %v）", st["message"], agent)
	}
	if got := e.envValue("IMAGE_TAG"); got != "1.0.0" {
		t.Errorf("回退后 IMAGE_TAG 应是旧版本：%q", got)
	}
}

// 回退时看到的新版本日志里要带上 agent 的（agent 起不来是最常见的原因之一）。
func TestUpdate_RollbackShowsAgentLogs(t *testing.T) {
	e := newEnv(t)
	e.set("health", "backend healthy\nagent starting\nweb\n")
	e.set("logs_agent", "AGENT-LOG-MARKER")
	out, _, _ := e.run("--tag", "1.1.0", "--timeout", "1")
	if !strings.Contains(out, "AGENT-LOG-MARKER") {
		t.Errorf("回退时应打印 agent 的日志：\n%s", out)
	}
}

// 旧部署的 web 占用宿主机端口。即使后台使用 --keep-orphans，也只能在备份后移除它。
func TestUpdate_UnifiedImageMigration(t *testing.T) {
	e := newEnv(t)
	e.fetchCompose("unified")
	e.set("running", "backend\nagent\nplugin-runner\npostgres\nredis\n")
	e.set("health", unifiedHealth)
	e.set("refs", "ghcr.io/team/video-canvas:1.1.0\n")
	e.set("images", strings.ReplaceAll(projectImages, "video-canvas-backend", "video-canvas"))
	e.set("containers", "stopped\n")
	e.set("container_image_stopped", "sha256:inuse")
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "10", "--keep-orphans")
	calls := e.calls()
	if code != 0 || st["state"] != "succeeded" || len(e.imageRemovals()) != 3 {
		t.Fatalf("无 web 服务也应确认新版本、清理统一镜像：%d %v\n%s\n%s", code, st, out, calls)
	}
	backup, remove, up := strings.Index(calls, "node dist/backup-cli.js"), strings.Index(calls, "rm -sf web"), strings.Index(calls, "compose up -d")
	if backup < 0 || remove < backup || up < remove || strings.Contains(calls, "--remove-orphans") {
		t.Fatalf("应在备份后、启动前释放端口，保留 updater：\n%s", calls)
	}
}

func (e *env) fetchCompose(layout string) {
	e.t.Helper()
	if err := os.WriteFile(filepath.Join(e.bin, "curl"), []byte(`#!/usr/bin/env bash
echo "`+layout+`" > "${@: -1}"
`), 0o755); err != nil {
		e.t.Fatal(err)
	}
}

func TestUpdate_UnifiedStartupFailureRestoresLegacyWeb(t *testing.T) {
	e := newEnv(t)
	e.fetchCompose("unified")
	e.set("fail_unified", "1")
	e.set("health_json", `{"version":"v1.0.0"}`)
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "10", "--keep-orphans")
	if code == 0 || st["state"] != "failed_rolled_back" || e.envValue("IMAGE_TAG") != "1.0.0" ||
		mustRead(t, filepath.Join(e.root, "docker-compose.yml")) != "legacy\n" || !strings.Contains(e.calls(), "rm -sf web") {
		t.Fatalf("应恢复旧版服务、配置和版本：%d %v\n%s\n%s", code, st, out, e.calls())
	}
}

func TestUpdate_DoesNotIgnoreMissingLegacyWeb(t *testing.T) {
	e := newEnv(t)
	e.set("health", unifiedHealth)
	e.set("running", "backend\nagent\nplugin-runner\npostgres\nredis\n")
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "1")
	if code == 0 || st["state"] == "succeeded" {
		t.Fatalf("旧版缺少 web 不能算就绪：%s", out)
	}
}

// 不能在 Agent 已退出的情况下把迁移标为成功并丢弃旧的 Compose 备份。
func TestUpdate_UnifiedMissingAgent(t *testing.T) {
	e := newEnv(t)
	e.fetchCompose("unified")
	e.set("running", "backend\nplugin-runner\npostgres\nredis\n")
	e.set("health", "backend healthy\nplugin-runner healthy\npostgres healthy\nredis healthy\n")
	out, code, st := e.run("--tag", "1.1.0", "--timeout", "0")
	if code == 0 || st["state"] == "succeeded" || e.envValue("IMAGE_TAG") != "1.0.0" ||
		mustRead(t, filepath.Join(e.root, "docker-compose.yml")) != "legacy\n" {
		t.Fatalf("缺少 agent 时应恢复原来的版本和配置：%v\n%s", st, out)
	}
}
