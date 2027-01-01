package migration_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/service"
	"video-canvas/migrations"
)

func (a pluginTestAPI) assertListing(actor string, d service.ProductPluginPreflight, revision uint64, personal, added bool) {
	a.t.Helper()
	data := a.request("GET", "/apps", actor, "", nil, 200)
	var items []service.AppListing
	if err := json.Unmarshal(data, &items); err != nil || len(items) != 1 {
		a.t.Fatalf("apps = %s, err = %v", data, err)
	}
	item := items[0]
	if item.Personal != personal || item.Added != added || item.Revision != revision || item.Digest != d.Package.Digest || item.Manifest.PluginID != kitID || item.Kind != "tool" {
		a.t.Fatalf("unexpected app metadata = %s", data)
	}
}

func (a pluginTestAPI) choose(actor string, d service.ProductPluginPreflight, revision uint64, added bool, status int) {
	a.t.Helper()
	body := fmt.Appendf(nil, `{"digest":%q,"revision":%d,"added":%t}`, d.Package.Digest, revision, added)
	result := a.request("POST", "/apps/"+kitID, actor, "application/json", body, status)
	if status == 200 && string(result) != fmt.Sprintf(`{"added":%t}`, added) {
		a.t.Fatalf("selection = %s", result)
	}
}

func (a pluginTestAPI) scopedInstall(d service.ProductPluginPreflight, personal bool, status int) {
	a.t.Helper()
	fields := service.ProductPluginInstall{
		UploadID: d.UploadID, Digest: d.Package.Digest, ExpectedRevision: &d.ExpectedRevision,
		AcceptedPermissions: d.Package.Manifest.Permissions, Personal: &personal,
	}
	body, err := json.Marshal(fields)
	if err != nil {
		a.t.Fatal(err)
	}
	a.request("POST", "/admin/install", "first", "application/json", body, status)
}

func TestPersonalAppHTTP(t *testing.T) {
	db := connect(t, newSchema(t))
	runReal(t, db)
	api := pluginTestAPI{pluginRouter(db), t}
	draft := api.preflight(pluginTestZip(t, "1.0.0", "fixture"), 200)
	if !draft.SupportsPersonal {
		t.Fatal("first install must allow optional distribution")
	}
	api.scopedInstall(draft, true, 200)
	api.assertContributions(0)
	api.assertListing("user", draft, 1, true, false)
	path := "/plugins/" + kitID + "/1.0.0"
	api.request("GET", "/apps", "", "", nil, 401)
	api.request("GET", path, "", "", nil, 401)
	api.choose("", draft, 1, true, 401)
	api.request("GET", path, "user", "", nil, 404)
	api.request("POST", "/apps/"+kitID, "user", "application/json", []byte("{}"), 400)
	api.choose("user", draft, 1, true, 200)
	api.choose("user", draft, 1, true, 200)
	api.assertListing("user", draft, 1, true, true)
	api.assertListing("other", draft, 1, true, false)
	api.assertContributions(1)
	api.request("GET", path, "user", "", nil, 200)
	api.request("GET", path, "other", "", nil, 404)
	api.choose("user", draft, 1, false, 200)
	api.choose("user", draft, 1, false, 200)
	api.assertContributions(0)
	api.request("GET", path, "user", "", nil, 404)
	api.choose("user", draft, 1, true, 200)
	api.checkVersionSwitch(draft)
	var count int64
	if err := db.Model(&model.PersonalApp{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("remaining personal choices = %d, err = %v", count, err)
	}
}

func (a pluginTestAPI) checkVersionSwitch(draft service.ProductPluginPreflight) {
	a.t.Helper()
	upgrade := a.preflight(pluginTestZip(a.t, "1.1.0", "upgrade"), 200)
	if upgrade.SupportsPersonal {
		a.t.Fatal("upgrade must retain distribution mode")
	}
	a.scopedInstall(upgrade, false, 409)
	a.install(upgrade, "first", 200)
	a.assertListing("user", upgrade, 2, true, false)
	a.assertContributions(0)
	a.choose("user", draft, 2, true, 409)
	a.choose("user", upgrade, 1, true, 409)
	a.request("GET", "/plugins/"+kitID+"/1.0.0", "user", "", nil, 404)
	a.request("GET", "/plugins/"+kitID+"/1.1.0", "user", "", nil, 404)
	path := "/apps/" + kitID + "/versions"
	versions := a.request("GET", path, "user", "", nil, 200)
	var history []map[string]any
	if err := json.Unmarshal(versions, &history); err != nil || len(history) != 2 {
		a.t.Fatalf("versions = %s, err = %v", versions, err)
	}
	for i, d := range []service.ProductPluginPreflight{draft, upgrade} {
		row := history[i]
		if len(row) != 3 || row["version"] != d.Package.Manifest.Version || row["digest"] != d.Package.Digest || row["active"] != (i == 1) {
			a.t.Fatalf("unexpected version metadata = %s", versions)
		}
	}
	a.choose("other", upgrade, 2, true, 200)
	a.operate("rollback", "1.0.0", 2, 200)
	a.assertListing("user", draft, 3, true, true)
	a.assertListing("other", draft, 3, true, false)
	a.choose("user", draft, 1, false, 409)
	a.assertListing("user", draft, 3, true, true)
	a.operate("disable", "", 3, 200)
	a.assertContributions(0)
	a.choose("user", draft, 4, true, 409)
	a.request("GET", path, "user", "", nil, 404)
	a.request("GET", "/plugins/"+kitID+"/1.0.0", "user", "", nil, 404)
	a.operate("enable", "", 4, 200)
	a.assertContributions(1)
	a.operate("uninstall", "", 5, 200)
	a.assertContributions(0)
	a.request("GET", path, "user", "", nil, 404)
	reinstalled := a.preflight(pluginTestZip(a.t, "1.0.0", "fixture"), 200)
	if !reinstalled.SupportsPersonal {
		a.t.Fatal("reinstallation should allow scope selection")
	}
	a.install(reinstalled, "first", 200)
	a.assertListing("user", reinstalled, 7, false, false)
	a.assertContributions(1)
}

func TestPersonalAppMigrationPreservesInstanceTools(t *testing.T) {
	db := connect(t, newSchema(t))
	for _, name := range []string{"0098_product_plugins.sql", "0100_personal_apps.sql"} {
		sql, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Exec(string(sql)).Error; err != nil {
			t.Fatal(err)
		}
		if name == "0098_product_plugins.sql" {
			if err := db.Exec("INSERT INTO product_plugins VALUES ('existing','1.0.0',true,1)").Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	var state model.ProductPlugin
	if err := db.Take(&state).Error; err != nil || state.Personal || !state.Enabled || state.Active != "1.0.0" {
		t.Fatalf("legacy state: %+v, err = %v", state, err)
	}
	var count int64
	if err := db.Model(&model.PersonalApp{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("preinstalled choices = %d, err = %v", count, err)
	}
}
