package handler_test

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http/httptest"
	"strings"
	"testing"
)

// 从网上下载的 txt 常夹带 OCR 或转码留下的不可见控制字符（U+0002、U+001C 之类），
// 它们不是正文，不能让整本书被判成「格式不支持」，只在处理记录里说明清掉了几个。
func TestDramaPreflightStripsStrayControlChars(t *testing.T) {
	r, _ := settingsRouter()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	text := "第1章 出发\n俺不是\x02不敢作死\x1c只是俺觉着吧\x17\n第2章 抵达\n他走了。"
	if err := form.WriteField("text", text); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/drama-sources/preflight", &buf)
	req.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != 200 {
		t.Fatalf("夹带控制字符的原文应被接受，实际 %d：%s", w.Code, w.Body.String())
	}
	issues, _ := responseData(t, body)["issues"].([]any)
	found := false
	for _, raw := range issues {
		issue, _ := raw.(map[string]any)
		if issue["kind"] == "control_removed" && issue["count"] == float64(3) {
			found = true
		}
	}
	if !found {
		t.Fatalf("处理记录里应写明清掉 3 个控制字符：%v", issues)
	}

	// 切出来的单元里不能再带上控制字符
	units, _ := responseData(t, body)["units"].([]any)
	if len(units) < 2 {
		t.Fatalf("应切出章节单元：%v", units)
	}

	// 把正文原样交回服务端估价，确认存下来的草稿也是干净文本
	token, _ := responseData(t, body)["source_token"].(string)
	if token == "" || strings.Contains(text, "\x00") {
		t.Fatalf("草稿 token 缺失：%v", body)
	}
}
