package prompts_test

import (
	"strings"
	"testing"

	"video-canvas/internal/agent/prompts"
)

func TestAdmin_PersonalAppsRequireConfirmation(t *testing.T) {
	got := prompts.Admin([]byte(`{}`))
	for _, want := range []string{"默认由实例统一提供", "本人确认当前版本", "升级和回滚保留分发范围"} {
		if !strings.Contains(got, want) {
			t.Errorf("缺少个人安装说明 %q", want)
		}
	}
}
