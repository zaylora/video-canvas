package drama_test

import (
	"io/fs"
	"regexp"
	"sort"
	"strings"
	"testing"

	. "video-canvas/internal/drama"
	"video-canvas/migrations"
)

// pageOfStep 是环节到创作页的对照，与 service.DramaPromptPages 保持一致。
var pageOfStep = map[string]string{
	"plan":          "plan",
	"scripts":       "scripts",
	"assets":        "breakdown",
	"asset_prompts": "asset_prompts",
	"video":         "storyboard",
	"board":         "board",
}

var (
	seededEnglishBody = regexp.MustCompile(`(?s)\('(\w+)', 'Standard', '[^']*', \$drama_body\$(.*?)\$drama_body\$\)`)
	cjkRune           = regexp.MustCompile(`\p{Han}`)
	latinRune         = regexp.MustCompile(`[A-Za-z]`)
)

// seededBodiesFromMigrations 按文件名顺序扫描全部迁移，收集英文预设正文的**最终**取值：
// 0070 播初版，后续迁移（如 0081 的段长预算）可以覆盖它，同一 step 以最后一次为准。
// 只扫单个迁移会让「新增一条迁移覆盖正文」绕过本约束，正文照样能和内置 md 漂移。
func seededBodiesFromMigrations(t *testing.T) map[string]string {
	t.Helper()
	names, err := fs.Glob(migrations.FS, "*.sql")
	if err != nil {
		t.Fatalf("列出迁移失败：%v", err)
	}
	sort.Strings(names)
	found := map[string]string{}
	for _, name := range names {
		raw, err := fs.ReadFile(migrations.FS, name)
		if err != nil {
			t.Fatalf("读取迁移 %s 失败：%v", name, err)
		}
		for _, m := range seededEnglishBody.FindAllStringSubmatch(string(raw), -1) {
			found[m[1]] = strings.TrimSpace(m[2])
		}
	}
	return found
}

// TestEnglishPresetsSeededFromBuiltin 保证迁移里播下的英文预设正文与编译进二进制的英文正文逐字一致。
//
// 这两份东西是同一段文字的两次落盘：一份在 prompts/body/*.en.md（内置兜底），
// 一份在 0070 迁移（后台可编辑的初始值）。改了 MD 不改迁移，库里的「标准版」就是旧的，
// 运营以为自己在改最新版提示词；反过来也一样。只在测试里能挡住这种漂移。
func TestEnglishPresetsSeededFromBuiltin(t *testing.T) {
	found := seededBodiesFromMigrations(t)
	if len(found) != len(pageOfStep) {
		t.Fatalf("迁移里播下的英文预设 = %d 条，期望 %d 条：%v", len(found), len(pageOfStep), keysOf(found))
	}
	for step, page := range pageOfStep {
		want := PromptBodyLang(page, LanguageEN)
		if strings.TrimSpace(found[step]) != want {
			t.Fatalf("%s 的英文预设正文与内置英文正文不一致（迁移 %d 字 / 内置 %d 字）",
				step, len(found[step]), len(want))
		}
		// 英文正文里必然出现中文，但只该出现在协议标记上：栏名【画幅风格】、时间码 `0-3秒`、
		// `角色（语气）：『』`、必须逐字复制的【限制】那一行。所以不能简单地「不含汉字」，
		// 改用拉丁字母与汉字的比例来判——真写成中文的正文，汉字会压过拉丁。
		latin := len(latinRune.FindAllString(found[step], -1))
		if han := len(cjkRune.FindAllString(found[step], -1)); han*5 > latin {
			t.Fatalf("%s 的英文预设正文里汉字 %d 个、拉丁字母 %d 个，疑似没有真正写成英文", step, han, latin)
		}
	}
}

// TestEnglishBodyCoversEveryStep 保证六个环节都有英文正文：少一个，英文项目的那个环节就会说中文。
func TestEnglishBodyCoversEveryStep(t *testing.T) {
	for step, page := range pageOfStep {
		if body := strings.TrimSpace(PromptBodyLang(page, LanguageEN)); body == "" {
			t.Fatalf("%s 没有英文正文", step)
		}
		if PromptBodyLang(page, LanguageEN) == strings.TrimSpace(PromptBody(page)) {
			t.Fatalf("%s 的英文正文退回了中文版", step)
		}
	}
}

// TestEnglishBoardKeepsPlaceholders 保证故事板英文正文仍然是可用的模板：
// 占位符是前端替换用的，翻译时漏掉一个，宫格图就不出画面。
func TestEnglishBoardKeepsPlaceholders(t *testing.T) {
	body := PromptBodyLang("board", LanguageEN)
	for _, name := range []string{"列数", "行数", "格数", "比例", "画面"} {
		if !strings.Contains(body, "{{"+name+"}}") {
			t.Fatalf("英文故事板模板缺少占位符 %q", name)
		}
	}
}

func keysOf(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
