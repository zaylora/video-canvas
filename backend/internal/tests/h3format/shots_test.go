package h3format_test

import (
	"strings"
	"testing"

	"video-canvas/internal/h3format"
)

// 镜头头：[Shot 1] 不写时间；从 [Shot 2] 起每镜写切点 At MM:SS.mmm，切点严格递增且小于片段时长；镜头从 1 起连续编号。
// 句子中间提到的镜头号（retention_analysis 的 "appears in [Shot 1]"、"from [Shot 1] to [Shot 2]"）不算镜头头。
func TestCheckShotTimes(t *testing.T) {
	head := "integrated_multimodal_description: [Shot 1] A man presses the stele."
	for _, tc := range []struct {
		name, out string
		ok        bool
	}{
		{"没有镜头头不检查", "integrated_multimodal_description: A man presses the stele.", true},
		{"单镜不写时间", head, true},
		{"同一行里的第二镜", head + " [Shot 2] At 00:05.000, the camera cuts to him.", true},
		{"每镜一行", head + "\n[Shot 2] At 00:03.000, the shot cuts.\n[Shot 3] At 00:06.500, the camera cuts.", true},
		{"句中提到的镜头号不算", head + " [Shot 2] At 00:05.000, the camera cuts. Sound runs from [Shot 1] to [Shot 2].", true},
		{"全参考的 retention 行不算", "retention_analysis:\n<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved.\n\ndetailed_description:\n[Shot 1] A wide shot.\n[Shot 2] At 00:04.000, the shot cuts.", true},
		{"第二镜漏写时间", head + " [Shot 2] The camera cuts to him.", false},
		{"后面几镜都没写时间", head + "\n[Shot 2] The shot cuts.\n[Shot 3] The camera cuts.", false},
		{"切点不递增", head + "\n[Shot 2] At 00:05.000, the shot cuts.\n[Shot 3] At 00:04.000, the camera cuts.", false},
		{"切点等于片段时长", head + " [Shot 2] At 00:09.000, the camera cuts.", false},
		{"镜头编号跳号", head + " [Shot 3] At 00:05.000, the camera cuts.", false},
		{"镜头编号重新从 1 开始", head + "\n[Shot 2] At 00:03.000, the shot cuts.\n[Shot 1] A wide shot again.", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := h3format.CheckShotTimes(tc.out, 9, nil)
			if (err == nil) != tc.ok {
				t.Fatalf("err=%v", err)
			}
		})
	}
	err := h3format.CheckShotTimes(head+" [Shot 2] The camera cuts.", 9, nil)
	if err == nil || !strings.Contains(err.Error(), "[Shot 2]") || !strings.Contains(err.Error(), "At MM:SS.mmm") {
		t.Fatalf("报错要指出哪一镜、该怎么写：%v", err)
	}
}
