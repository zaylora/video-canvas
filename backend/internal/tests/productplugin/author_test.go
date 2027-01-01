package productplugin_test

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"video-canvas/internal/productplugin"
)

// 前后端共用本仓库的清单样例，用原始声明测试上传时的 JSON 解码与版本入库后的回读。
func TestAuthorContract(t *testing.T) {
	raw, err := os.ReadFile("../../../../docs/contracts/plugin-author.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Author json.RawMessage
		Valid  bool
	}
	if err = json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("contract: %v", err)
	}
	for i, tc := range cases {
		got, err := productplugin.Read(archive(t, withAuthor(string(tc.Author)), panel), "0.8.5")
		if (err == nil) != tc.Valid {
			t.Errorf("case %d: want valid %t, got %v", i, tc.Valid, err)
		}
		if tc.Valid && err == nil {
			checkStoredAuthor(t, got.Manifest, string(tc.Author))
		}
	}
}

func withAuthor(author string) string {
	return `{"author":` + author + "," + manifest[1:]
}

func checkStoredAuthor(t *testing.T, m productplugin.Manifest, want string) {
	t.Helper()
	stored, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]json.RawMessage
	if err = json.Unmarshal(stored, &record); err != nil {
		t.Fatal(err)
	}
	var expected map[string]string
	var got map[string]string
	if want == "" {
		if _, ok := record["author"]; ok {
			t.Fatal("old package gained an author")
		}
		return
	}
	if json.Unmarshal([]byte(want), &expected) != nil || json.Unmarshal(record["author"], &got) != nil ||
		len(expected) != len(got) || expected["name"] != got["name"] || expected["url"] != got["url"] {
		t.Fatal("author was lost or rewritten")
	}
	var restored productplugin.Manifest
	if err = json.Unmarshal(stored, &restored); err != nil || restored.Validate("0.8.5") != nil {
		t.Fatalf("reloading manifest: %v", err)
	}
}

func TestAuthorLegacyAndBoundaries(t *testing.T) {
	old, err := productplugin.Read(archive(t, manifest, panel), "0.8.5")
	if err != nil {
		t.Fatal(err)
	}
	checkStoredAuthor(t, old.Manifest, "")
	name := func(s string) string { return `{"name":"` + s + `"}` }
	homepage := func(s string) string { return `{"name":"A","url":"` + s + `"}` }
	for _, valid := range []string{name(strings.Repeat("🎨", 64)), name(`\ud83c\udfa8`), name("�"), homepage("https://a:65535/path%2F?a=b#x"), homepage("https://a/" + strings.Repeat("a", 2038))} {
		if _, err = productplugin.Read(archive(t, withAuthor(valid), panel), "0.8.5"); err != nil {
			t.Errorf("valid declaration: %v", err)
		}
	}
	for _, invalid := range []string{
		name(strings.Repeat("🎨", 65)), name(`\ud800`), name(`\udc00`), name(`a\u2028b`), name(`a\u2029b`),
		`{"Name":"A"}`, `{"name":"A","name":"B"}`, `{"name":null}`, `{"name":"A","URL":"https://a"}`,
		homepage("https://a/" + strings.Repeat("a", 2039)), homepage("https://a:0"), homepage("https://a:65536"), homepage("https://a./"),
		homepage("https://-a/"), homepage("https://a/%G0"), homepage("https://a/<>"), homepage("https://" + strings.Repeat("a", 64)),
		homepage("https://例子.cn/"), homepage("HTTPS://site.test/"), homepage("https://a/a@b%"), homepage("https://a/\""),
	} {
		if _, err = productplugin.Read(archive(t, withAuthor(invalid), panel), "0.8.5"); err == nil {
			t.Errorf("accepted invalid author %.90q", invalid)
		}
	}
}
