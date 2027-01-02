package h3format_test

import (
	"strings"
	"testing"

	"video-canvas/internal/h3format"
)

const sample = "subject_definitions:\n<Subject 1> is a cat in <Picture 1>.\n\nsummary:\n[reference generation] A cat.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - fur.\n\ndetailed_description:\n[Shot 1] The cat yawns.\n\noverall_soundscape:\nRoom tone.\n\nnon_diegetic_music:\nN/A"

func TestCheck(t *testing.T) {
	if err := h3format.Check(sample); err != nil {
		t.Fatal(err)
	}
	if err := h3format.Check(strings.Replace(sample, "summary:", "Summary:", 1)); err == nil || !strings.Contains(err.Error(), "summary") {
		t.Fatalf("缺段应报出段名：%v", err)
	}
	swapped := strings.NewReplacer("overall_soundscape:", "non_diegetic_music:", "non_diegetic_music:", "overall_soundscape:").Replace(sample)
	if err := h3format.Check(swapped); err == nil || !strings.Contains(err.Error(), "顺序") {
		t.Fatalf("顺序错应报错：%v", err)
	}
	// 段名必须在行首：正文里提到段名不算
	if h3format.Index("text mentions summary: here", "summary") != -1 {
		t.Fatal("行中的段名不算")
	}
}

func TestBody(t *testing.T) {
	if got := h3format.Body(sample, "subject_definitions"); got != "<Subject 1> is a cat in <Picture 1>." {
		t.Fatalf("got %q", got)
	}
	if got := h3format.Body(sample, "non_diegetic_music"); got != "N/A" {
		t.Fatalf("最后一段到全文末尾：%q", got)
	}
	if got := h3format.Body("summary: x", "retention_analysis"); got != "" {
		t.Fatalf("没有这段为空串：%q", got)
	}
}

// CheckReference 是全参考写法在官方指南里的结构要求：六段齐全有序；<Subject N> 在 subject_definitions 行首定义、
// 从 1 起连续编号、正文用到的都定义过；summary 以任务类型开头。参考来源怎么写（素材编号、引用）由调用方各自约定，这里不管。
func TestCheckReference(t *testing.T) {
	ok := "subject_definitions:\n<Subject 1> is a cat in a garden.\n<Subject 2> is the garden.\n\nsummary:\n[reference generation] <Subject 1> naps in <Subject 2>.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - fur.\n\ndetailed_description:\n[Shot 1] <Subject 1> yawns in <Subject 2>.\n\noverall_soundscape:\nBirdsong.\n\nnon_diegetic_music:\nN/A"
	if err := h3format.CheckReference(ok); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, out, want string }{
		{"缺段", strings.Replace(ok, "retention_analysis:", "retention:", 1), "retention_analysis"},
		{"用了没定义的主体", strings.Replace(ok, "[Shot 1] <Subject 1>", "[Shot 1] <Subject 3>", 1), "<Subject 3>"},
		{"定义不在行首", strings.Replace(ok, "\n<Subject 2> is the garden.", " <Subject 2> is the garden.", 1), "<Subject 2>"},
		{"编号不连续", strings.ReplaceAll(ok, "<Subject 2>", "<Subject 3>"), "<Subject 2>"},
		{"summary 缺任务类型", strings.Replace(ok, "[reference generation] ", "", 1), "summary"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := h3format.CheckReference(tc.out)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("应报出 %s：%v", tc.want, err)
			}
		})
	}
}

// 残缺的标签视频模型认不出，对应的参考图就没人指认；画面文字里恰好同前缀的单词不算标签。
func TestRejectMalformedReferenceLabels(t *testing.T) {
	text := "integrated_multimodal_description: [Shot 1] A cat.\n\noverall_soundscape: N/A\n\nnon_diegetic_music: N/A"
	for _, label := range []string{"<Subject5_placeholder>", "<Subject3-placeholder>", "<Subject 1_placeholder>", "<Subject N>", "<Subject 0>", "<Subject 01>", "<subject 1>", "<Picture2>", "<Video ?>", "<Audio_2>", "<Subject 1"} {
		t.Run(label, func(t *testing.T) {
			bad := strings.Replace(sample, "A cat.", "A cat "+label, 1)
			if err := h3format.CheckReference(bad); err == nil || !strings.Contains(err.Error(), label) {
				t.Errorf("全参考应指出残留标签 %s，实际 %v", label, err)
			}
			if err := h3format.CheckText(text + "\n" + label); err == nil {
				t.Errorf("文生应拒绝残留标签 %s", label)
			}
		})
	}
	good := sample + "\n<d>[Chinese] 这段文字有 placeholder 和 Subject。</d><scenetrans><cutoff> <Picture 2> <Video 1> <Audio 1>"
	if err := h3format.CheckReference(good); err != nil {
		t.Fatal(err)
	}
	if err := h3format.CheckText(text + "\n<d>[English] Subjective, audio and video.</d> The sign reads \"<AudioBook>\"."); err != nil {
		t.Fatal(err)
	}
}

// CheckText 是文生写法：三个字段齐全，不出现全参考写法的标签。
func TestCheckText(t *testing.T) {
	ok := "integrated_multimodal_description: [Shot 1] A cat yawns.\n\noverall_soundscape: Birdsong.\n\nnon_diegetic_music: N/A"
	if err := h3format.CheckText(ok); err != nil {
		t.Fatal(err)
	}
	if err := h3format.CheckText(strings.Replace(ok, "overall_soundscape", "soundscape", 1)); err == nil || !strings.Contains(err.Error(), "overall_soundscape") {
		t.Fatalf("缺字段应报出字段名：%v", err)
	}
	if err := h3format.CheckText(strings.Replace(ok, "A cat", "<Subject 1>", 1)); err == nil || !strings.Contains(err.Error(), "<Subject 1>") {
		t.Fatalf("文生写法出现参考标签应报错：%v", err)
	}
}
