package h3format

import (
	"fmt"
	"regexp"
	"strconv"
)

// shotHead 是一个镜头的开头：[Shot N]，后面可选切点时间 At MM:SS.mmm。
// 只认出现在全文开头、行首、冒号或句末标点之后的；句子中间提到的镜头号
// （retention_analysis 的 "appears in [Shot 1]"、"from [Shot 1] to [Shot 2]"）不算。
var shotHead = regexp.MustCompile(`(?:^|[\n:.!?])\s*\[Shot (\d+)\](?:\s*At\s+(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?)?`)

// CheckShotTimes 检查镜头头：镜头从 [Shot 1] 起连续编号；[Shot 1] 不写时间，从 [Shot 2] 起每镜以
// "[Shot N] At MM:SS.mmm," 开头；切点严格递增且小于片段时长（最后一镜持续到片段结束）。
// 没有镜头头的稿子不检查。漏写时间时视频照样切镜，但切在哪里不受提示词控制。
func CheckShotTimes(out string, seconds int) error {
	last := 0.0
	for i, m := range shotHead.FindAllStringSubmatch(out, -1) {
		n, _ := strconv.Atoi(m[1])
		if n != i+1 {
			return fmt.Errorf("镜头要从 [Shot 1] 起连续编号，第 %d 个镜头写成了 [Shot %d]", i+1, n)
		}
		if n == 1 {
			continue
		}
		if m[2] == "" {
			return fmt.Errorf("[Shot %d] 缺少切点时间：从 [Shot 2] 起每镜以 `[Shot N] At MM:SS.mmm,` 开头", n)
		}
		minutes, _ := strconv.Atoi(m[2])
		secs, _ := strconv.Atoi(m[3])
		at := float64(minutes*60 + secs)
		if m[4] != "" {
			frac, _ := strconv.ParseFloat("0."+m[4], 64)
			at += frac
		}
		cut := strconv.FormatFloat(at, 'f', -1, 64)
		if at <= last {
			return fmt.Errorf("[Shot %d] 的切点 %s 秒不晚于上一个切点，切点时间要严格递增", n, cut)
		}
		if at >= float64(seconds) {
			return fmt.Errorf("[Shot %d] 的切点 %s 秒不小于片段时长 %d 秒，最后一镜要在片段结束前开始", n, cut, seconds)
		}
		last = at
	}
	return nil
}
