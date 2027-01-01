package handler_test

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// slowReader 在第一次读到数据后停一下再继续，模拟上行慢的浏览器上传：
// 正文已经到了一点，剩下的要等网络。
type slowReader struct {
	r     io.Reader
	delay time.Duration
	read  bool
}

func (s *slowReader) Read(p []byte) (int, error) {
	n, err := s.r.Read(p)
	if !s.read {
		s.read = true
		time.Sleep(s.delay)
	}
	return n, err
}

func multipartTextBody(t *testing.T, text string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if err := form.WriteField("text", text); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), form.FormDataContentType()
}

// 全局 ReadTimeout 只有 10 秒，几 MB 的原文在慢速上行下一定读不完；预检路由必须自己放宽读写超时，
// 否则 multipart 解析会拿到 i/o timeout，用户只看到一个笼统的 10001「请求参数格式错误」。
func TestDramaPreflightRelaxesDeadlinesForSlowUpload(t *testing.T) {
	r, _ := settingsRouter()
	ts := httptest.NewUnstartedServer(r)
	ts.Config.ReadTimeout = 200 * time.Millisecond
	ts.Start()
	defer ts.Close()

	body, contentType := multipartTextBody(t, strings.Repeat("烽火逃兵小说正文。", 20000))
	req, err := http.NewRequest("POST", ts.URL+"/drama-sources/preflight", &slowReader{r: bytes.NewReader(body), delay: 600 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	req.ContentLength = int64(len(body))

	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("请求失败：%v", err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("慢速上传应被接受，实际 %d：%s", resp.StatusCode, out)
	}
}

// 超过 64MB 请求体上限时说清楚是上传太大，不再落进笼统的 10001 参数错误。
func TestDramaPreflightTooLargeBodyMessage(t *testing.T) {
	r, _ := settingsRouter()
	req := httptest.NewRequest("POST", "/drama-sources/preflight", io.LimitReader(zeroReader{}, 65<<20))
	req.Header.Set("Content-Type", "multipart/form-data; boundary=drama-boundary")
	// 先写出合法的 multipart 头，让解析器开始读 file 字段再超限
	req.Body = io.NopCloser(io.MultiReader(
		strings.NewReader("--drama-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"原文.txt\"\r\nContent-Type: text/plain\r\n\r\n"),
		io.LimitReader(zeroReader{}, 65<<20),
	))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != http.StatusBadRequest || responseCode(t, body) != 67002 {
		t.Fatalf("超限应报 67002，实际 %d %+v", w.Code, body)
	}
	if msg, _ := body["msg"].(string); !strings.Contains(msg, "64MB") {
		t.Fatalf("提示应说明 64MB 上限，实际 %q", msg)
	}
}

// zeroReader 一直返回 0，配合 LimitReader 流式构造超大请求体而不真实分配内存。
type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'a'
	}
	return len(p), nil
}
