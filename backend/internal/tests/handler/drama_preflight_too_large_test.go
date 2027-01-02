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

// 读超时发生后，服务端必须还能把 67002 的错误响应写回真实连接；
// 读写截止若是同一时刻，客户端只会收到 unexpected EOF。
func TestDramaPreflightReadTimeoutStillWritesError(t *testing.T) {
	r, _ := settingsRouter()
	ts := httptest.NewUnstartedServer(r)
	ts.Config.ReadTimeout = 200 * time.Millisecond
	ts.Start()
	defer ts.Close()

	// 把读 / 写截止等比缩短：handler 用 10 分钟 + 30 秒，测试里改不了常量，
	// 所以改用真实 TCP 的读超时触发，再断言客户端拿到的是完整 HTTP 响应而不是 EOF。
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
	req := "POST /drama-sources/preflight HTTP/1.1\r\nHost: t\r\nContent-Type: " + fw.FormDataContentType() + "\r\nContent-Length: 999999999\r\n\r\n" + head
	if _, err := io.WriteString(conn, req); err != nil {
		t.Fatal(err)
	}

	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("读超时后应收到完整错误响应，实际：%v", err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	var body map[string]any
	if err := json.Unmarshal(out, &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", out)
	}
	if resp.StatusCode != http.StatusBadRequest || responseCode(t, body) != 67002 {
		t.Fatalf("读超时应返回 400/67002，实际 %d %s", resp.StatusCode, out)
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

// 分块传输没有 Content-Length，65MB 的 text 字段要由 multipart 解析报 ErrMessageTooLarge，
// 这时也要返回 67002，不能落进笼统的 10001。
func TestDramaPreflightChunkedTextTooLarge(t *testing.T) {
	r, _ := settingsRouter()
	boundary := "drama-boundary"
	// text 是非文件字段，Gin 解析时读进内存，超过 MaxBytesReader 上限后返回 multipart.ErrMessageTooLarge。
	body := io.MultiReader(
		strings.NewReader("--"+boundary+"\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\n"),
		io.LimitReader(zeroReader{}, 65<<20),
		strings.NewReader("\r\n--"+boundary+"--\r\n"),
	)
	req := httptest.NewRequest("POST", "/drama-sources/preflight", body)
	req.Header.Set("Content-Type", "multipart/form-data; boundary="+boundary)
	req.ContentLength = -1 // 分块传输：没有声明长度
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != 400 || responseCode(t, resp) != 67002 {
		t.Fatalf("分块 text 超限应报 67002，实际 %d %+v", w.Code, resp)
	}
}
