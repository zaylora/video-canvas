package handler_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// preflightDeadlineWriter 将 handler 设置的读写截止时间一起前移，保留两者的真实间隔。
// 只改 httptest.Server 的 ReadTimeout 会被 handler 重新设置的读截止时间覆盖。
type preflightDeadlineWriter struct {
	http.ResponseWriter
	shift time.Duration
}

func (w *preflightDeadlineWriter) SetReadDeadline(deadline time.Time) error {
	w.shift = time.Until(deadline) - 200*time.Millisecond
	return http.NewResponseController(w.ResponseWriter).SetReadDeadline(deadline.Add(-w.shift))
}

func (w *preflightDeadlineWriter) SetWriteDeadline(deadline time.Time) error {
	return http.NewResponseController(w.ResponseWriter).SetWriteDeadline(deadline.Add(-w.shift))
}

// 读超时发生后，服务端必须还能把 67002 的错误响应写回真实连接；
// 读写截止若是同一时刻，客户端只会收到 unexpected EOF。
func TestDramaPreflightReadTimeoutStillWritesError(t *testing.T) {
	r, _ := settingsRouter()
	ts := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.ServeHTTP(&preflightDeadlineWriter{ResponseWriter: w}, req)
	}))
	ts.Config.WriteTimeout = 200 * time.Millisecond
	ts.Start()
	defer ts.Close()

	// 声明 1 MiB，实际只发 multipart 开头，确保服务端在等剩余正文时超时。
	var buf strings.Builder
	fw := multipart.NewWriter(&buf)
	if _, err := fw.CreateFormFile("file", "novel.txt"); err != nil {
		t.Fatal(err)
	}
	head := buf.String() + strings.Repeat("a", 1024)

	conn, err := net.DialTimeout("tcp", ts.Listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	req := "POST /drama-sources/preflight HTTP/1.1\r\nHost: t\r\nContent-Type: " + fw.FormDataContentType() + "\r\nContent-Length: 1048576\r\n\r\n" + head
	if _, err := io.WriteString(conn, req); err != nil {
		t.Fatal(err)
	}

	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("读超时后应收到完整错误响应，实际：%v", err)
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("读取错误响应失败：%v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(out, &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", out)
	}
	if resp.StatusCode != http.StatusBadRequest || responseCode(t, body) != 67002 {
		t.Fatalf("读超时应返回 400/67002，实际 %d %s", resp.StatusCode, out)
	}
	if msg, _ := body["msg"].(string); !strings.Contains(msg, "上传中断或超时") {
		t.Fatalf("应命中读超时分支，实际 %s", out)
	}
}

// 直接提交已知超过 64MB 的 Content-Length 时不读正文，直接报 67002。
func TestDramaPreflightKnownContentLengthTooLarge(t *testing.T) {
	r, _ := settingsRouter()
	req := httptest.NewRequest("POST", "/drama-sources/preflight", bytes.NewReader(make([]byte, 1)))
	req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
	req.ContentLength = 65 << 20
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != 400 || responseCode(t, body) != 67002 {
		t.Fatalf("已知长度超限应报 67002，实际 %d %+v", w.Code, body)
	}
	if msg, _ := body["msg"].(string); !strings.Contains(msg, "64MB") {
		t.Fatalf("提示应说明 64MB 上限，实际 %q", msg)
	}
}

// 45 MiB 的纯文本超过 Gin 默认的非文件字段预算，但仍应交给服务层校验 500 万字上限。
func TestDramaPreflightTextLimits(t *testing.T) {
	const head = "--b\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\n"
	const tail = "\r\n--b--\r\n"
	for _, tc := range []struct {
		name    string
		size    int64
		chunked bool
		code    int
		message string
	}{
		{"已知长度超字数", 45 << 20, false, 67003, "500 万字"},
		{"分块超字数", 45 << 20, true, 67003, "500 万字"},
		{"已知长度超请求体上限", 65 << 20, false, 67002, "64MB"},
		{"分块超请求体上限", 65 << 20, true, 67002, "64MB"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, _ := settingsRouter()
			body := io.MultiReader(strings.NewReader(head), io.LimitReader(zeroReader{}, tc.size), strings.NewReader(tail))
			req := httptest.NewRequest(http.MethodPost, "/drama-sources/preflight", body)
			req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
			if tc.chunked {
				req.ContentLength = -1
				req.TransferEncoding = []string{"chunked"}
			} else {
				req.ContentLength = tc.size + int64(len(head)+len(tail))
			}
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			var resp map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("响应不是 JSON：%s", w.Body.String())
			}
			msg, _ := resp["msg"].(string)
			if w.Code != http.StatusBadRequest || responseCode(t, resp) != tc.code || !strings.Contains(msg, tc.message) {
				t.Fatalf("应返回 400/%d 并提示 %q，实际 %d %+v", tc.code, tc.message, w.Code, resp)
			}
		})
	}
}
