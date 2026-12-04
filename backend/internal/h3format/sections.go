// Package h3format 是 MiniMax H3 提示词在官方指南里的结构要求：全参考写法（Ref2VA）的段落结构——六个段名、
// 顺序和按段取正文（sections.go）；两种写法的结构校验（rules.go：全参考的 <Subject N> 定义与 summary 任务类型、文生的三个字段）；
// 两种写法共用的镜头头与切点时间（shots.go）。
// 依据官方 h3-prompt-writing 指南（MiniMax-AI/MiniMax-H3 skills/h3-prompt-writing/references/ref-en.txt）。
// 参考来源怎么写（素材编号、资产引用）是调用方自己的约定，不放在这里。
// 营销出片和短剧片场的 H3 转写共用。
package h3format

import (
	"fmt"
	"strings"
)

// Sections 是全参考写法的六段，顺序固定。
var Sections = []string{"subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"}

// Index 找段名（后跟冒号）出现在行首的位置；没有返回 -1。
func Index(out, name string) int {
	head := name + ":"
	if strings.HasPrefix(out, head) {
		return 0
	}
	if i := strings.Index(out, "\n"+head); i >= 0 {
		return i + 1
	}
	return -1
}

// Check 要求六个段名各在行首出现、按顺序排列。
func Check(out string) error {
	last := -1
	for _, name := range Sections {
		i := Index(out, name)
		if i < 0 {
			return fmt.Errorf("缺少段落 %s（段名后要跟冒号）", name)
		}
		if i < last {
			return fmt.Errorf("段落 %s 的顺序不对，六段必须按 %s 的顺序", name, strings.Join(Sections, " → "))
		}
		last = i
	}
	return nil
}

// Span 返回某段正文（不含段名）在 out 里的起止位置：到下一个出现的段名为止；没有这段返回 -1, -1。
func Span(out, name string) (int, int) {
	start := Index(out, name)
	if start < 0 {
		return -1, -1
	}
	start += len(name) + 1
	end := len(out)
	for _, other := range Sections {
		if i := Index(out, other); i >= start && i < end {
			end = i
		}
	}
	return start, end
}

// Body 是某段的正文（去掉首尾空白）；没有这段为空串。
func Body(out, name string) string {
	start, end := Span(out, name)
	if start < 0 {
		return ""
	}
	return strings.TrimSpace(out[start:end])
}
