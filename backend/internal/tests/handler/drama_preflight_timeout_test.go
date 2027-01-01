package handler_test

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

// timeoutReader 模拟上传中途网络读超时：multipart 解析会拿到一个 net.Error，
// 这时要给用户一句「上传中断或超时」，不能落进笼统的 10001 参数错误。
type timeoutReader struct{ read bool }

func (r *timeoutReader) Read(p []byte) (int, error) {
	if !r.read {
		r.read = true
		return copy(p, "--b\r\n"), nil
	}
	return 0, &fakeTimeout{}
}

type fakeTimeout struct{}

func (e *fakeTimeout) Error() string   { return "read tcp: i/o timeout" }
func (e *fakeTimeout) Timeout() bool   { return true }
func (e *fakeTimeout) Temporary() bool { return true }

func TestDramaPreflightTimeoutMessage(t *testing.T) {
	r, _ := settingsRouter()
	req := httptest.NewRequest("POST", "/drama-sources/preflight", &timeoutReader{})
	req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != 400 || responseCode(t, body) != 67002 {
		t.Fatalf("读超时应报 67002，实际 %d %+v", w.Code, body)
	}
	if msg, _ := body["msg"].(string); !strings.Contains(msg, "上传中断或超时") {
		t.Fatalf("提示应说明上传中断或超时，实际 %q", msg)
	}
}

// 非超时的读错误（连接被断开）仍走通用参数错误，不误报成超时。
type brokenReader struct{ read bool }

func (r *brokenReader) Read(p []byte) (int, error) {
	if !r.read {
		r.read = true
		return copy(p, "--b\r\n"), nil
	}
	return 0, errors.New("unexpected EOF")
}

func TestDramaPreflightBrokenUploadKeepsGenericMessage(t *testing.T) {
	r, _ := settingsRouter()
	req := httptest.NewRequest("POST", "/drama-sources/preflight", &brokenReader{})
	req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%s", w.Body.String())
	}
	if w.Code != 400 || responseCode(t, body) != 10001 {
		t.Fatalf("连接断开应报 10001，实际 %d %+v", w.Code, body)
	}
}
