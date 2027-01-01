package migration_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/initialize"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/service"
)

const kitID = "example.fixture"

func TestProductPluginHTTP(t *testing.T) {
	db := connect(t, newSchema(t))
	runReal(t, db)
	handler := initialize.NewProductPluginHandler(db)
	router := gin.New()
	auth := router.Group("", func(c *gin.Context) {
		actors := map[string]uint{"first": 101, "second": 102, "user": 200}
		c.Set(middleware.CtxUserIDKey, actors[c.GetHeader("X-Test-Actor")])
	})
	admin := auth.Group("/admin", middleware.RequireSuperAdmin(func(_ context.Context, id uint64) (string, error) {
		if id < 200 {
			return model.RoleSuperAdmin, nil
		}
		return model.RoleUser, nil
	}))
	admin.POST("/preflight", handler.Preflight)
	admin.POST("/install", handler.Install)
	admin.POST("/plugins/:id/:operation", handler.Operate)
	admin.GET("/plugins", handler.List)
	auth.GET("/contributions", handler.Contributions)
	auth.GET("/plugins/:id/:version", handler.Bundle)

	api := pluginTestAPI{router, t}
	api.request("GET", "/admin/plugins", "user", "", nil, 403)
	api.request("POST", "/admin/preflight", "first", "text/plain", nil, 400)
	api.request("POST", "/admin/install", "first", "application/json", []byte("{}"), 400)
	api.request("POST", "/admin/plugins/"+kitID+"/disable", "first", "application/json", []byte("{}"), 400)
	api.preflight([]byte("invalid ZIP"), 422)
	draft := api.preflight(pluginTestZip(t, "1.0.0", "fixture"), 200)
	api.assertContributions(0)
	api.install(draft, "second", 409)
	api.install(draft, "first", 200)
	api.install(draft, "first", 409)
	api.assertContributions(1)
	api.request("GET", "/plugins/"+kitID+"/1.0.0", "user", "", nil, 200)
	api.request("GET", "/admin/plugins", "first", "", nil, 200)

	sameVersion := api.preflight(pluginTestZip(t, "1.0.0", "different content"), 200)
	api.install(sameVersion, "first", 409)
	api.preflight(pluginTestZipWithAuthor(t, "1.1.0", "bad author", `null`), 422)
	const author = `{"name":"Studio","url":"https://example.org/"}`
	upgrade := api.preflight(pluginTestZipWithAuthor(t, "1.1.0", "fixture upgrade", author), 200)
	api.install(upgrade, "first", 200)
	api.assertActiveAuthor(true)
	api.request("GET", "/plugins/"+kitID+"/1.0.0", "user", "", nil, 404)
	api.operate("rollback", "1.0.0", 2, 200)
	api.assertActiveAuthor(false)
	api.operate("disable", "", 2, 409)
	api.operate("disable", "", 3, 200)
	api.assertContributions(0)
	api.request("GET", "/plugins/"+kitID+"/1.0.0", "user", "", nil, 404)
	api.operate("enable", "", 4, 200)
	api.assertContributions(1)
	api.operate("uninstall", "", 5, 200)
	api.assertContributions(0)
	var versions, audits int64
	if err := db.Model(&model.ProductPluginVersion{}).Count(&versions).Error; err != nil || versions != 0 {
		t.Fatalf("versions = %d, err = %v", versions, err)
	}
	if err := db.Model(&model.AdminAuditLog{}).Where("target_type = ?", "product_plugin").Count(&audits).Error; err != nil || audits != 6 {
		t.Fatalf("audits = %d, err = %v", audits, err)
	}
	if path := os.Getenv("TEST_PRODUCT_PLUGIN_ZIP"); path != "" {
		raw, err := os.ReadFile(filepath.Clean(path))
		if err != nil {
			t.Fatal(err)
		}
		pkg := api.preflight(raw, 200)
		api.install(pkg, "first", 200)
		api.assertContributions(1)
	}
}

type pluginTestAPI struct {
	router http.Handler
	t      *testing.T
}

func (a pluginTestAPI) request(method, path, actor, mime string, body []byte, status int) json.RawMessage {
	a.t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("X-Test-Actor", actor)
	req.Header.Set("Content-Type", mime)
	rec := httptest.NewRecorder()
	a.router.ServeHTTP(rec, req)
	if rec.Code != status {
		a.t.Fatalf("%s %s = %d, want %d: %s", method, path, rec.Code, status, rec.Body)
	}
	var response struct {
		Data json.RawMessage
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		a.t.Fatal(err)
	}
	return response.Data
}

func (a pluginTestAPI) assertContributions(n int) {
	a.t.Helper()
	var entries []service.ProductPluginContribution
	if err := json.Unmarshal(a.request("GET", "/contributions", "user", "", nil, 200), &entries); err != nil || len(entries) != n {
		a.t.Fatalf("contributions = %d, want %d, err = %v", len(entries), n, err)
	}
}

func (a pluginTestAPI) preflight(raw []byte, status int) service.ProductPluginPreflight {
	a.t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	file, err := writer.CreateFormFile("file", "fixture.zip")
	if err != nil {
		a.t.Fatal(err)
	}
	if _, err = file.Write(raw); err != nil {
		a.t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		a.t.Fatal(err)
	}
	data := a.request("POST", "/admin/preflight", "first", writer.FormDataContentType(), body.Bytes(), status)
	var draft service.ProductPluginPreflight
	if status == 200 {
		if err := json.Unmarshal(data, &draft); err != nil {
			a.t.Fatal(err)
		}
	}
	return draft
}

func (a pluginTestAPI) install(draft service.ProductPluginPreflight, actor string, status int) {
	a.t.Helper()
	body, err := json.Marshal(service.ProductPluginInstall{
		UploadID: draft.UploadID, Digest: draft.Package.Digest, ExpectedRevision: &draft.ExpectedRevision,
		AcceptedPermissions: draft.Package.Manifest.Permissions,
	})
	if err != nil {
		a.t.Fatal(err)
	}
	a.request("POST", "/admin/install", actor, "application/json", body, status)
}

func (a pluginTestAPI) operate(operation, version string, revision, status int) {
	a.t.Helper()
	body := fmt.Appendf(nil, `{"expectedRevision":%d,"version":%q}`, revision, version)
	a.request("POST", "/admin/plugins/"+kitID+"/"+operation, "first", "application/json", body, status)
}

func (a pluginTestAPI) assertActiveAuthor(present bool) {
	a.t.Helper()
	var entries []struct {
		Manifest map[string]json.RawMessage `json:"manifest"`
	}
	if err := json.Unmarshal(a.request("GET", "/contributions", "user", "", nil, 200), &entries); err != nil || len(entries) != 1 {
		a.t.Fatalf("expected one active contribution: %v", err)
	}
	raw, ok := entries[0].Manifest["author"]
	if ok != present {
		a.t.Fatalf("wrong author presence: %t", ok)
	}
	var author struct{ Name, URL string }
	if ok && (json.Unmarshal(raw, &author) != nil || author.Name != "Studio" || author.URL != "https://example.org/") {
		a.t.Fatal("incorrect author after install")
	}
}

func pluginTestZip(t *testing.T, version, title string) []byte {
	return pluginTestZipWithAuthor(t, version, title, "")
}

func pluginTestZipWithAuthor(t *testing.T, version, title, author string) []byte {
	t.Helper()
	manifest := fmt.Sprintf(`{"schemaVersion":1,"sdkVersion":1,"pluginId":%q,"version":%q,"title":%q,
	"hostRange":">=0.8.5 <1.0.0","entry":"dist/main.js","ui":"ui/panel.json","contributions":[
	{"surface":"canvas.nodeToolbar","nodeTypes":["image"],"actionId":"demo","label":"Demo","panel":"demo"}],
	"permissions":["canvas.image.read"]}`, kitID, version, title)
	if author != "" {
		manifest = `{"author":` + author + "," + manifest[1:]
	}
	var out bytes.Buffer
	writer := zip.NewWriter(&out)
	for _, entry := range [][2]string{
		{"manifest.json", manifest},
		{"dist/main.js", "definePlugin(1, { demo() { return null; } });"},
		{"ui/panel.json", `{"id":"demo","actionId":"demo","controls":[{"type":"button","label":"Demo","event":"demo"}]}`},
	} {
		dst, err := writer.Create(entry[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := strings.NewReader(entry[1]).WriteTo(dst); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
