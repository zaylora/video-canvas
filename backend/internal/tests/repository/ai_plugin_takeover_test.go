package repository_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/service/aiconfigfake"
)

func TestBuiltinTakeover(t *testing.T) {
	for _, test := range []struct{ name, reason string }{
		{"unconfirmed", "占用"}, {"wrong-key", "占用"}, {"new-upload", "版本"}, {"model", "模型"}, {"task", "任务"}, {"rollback", "injected"}, {"success", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx := context.Background()
			db := pluginTestDB(t)
			if err := db.AutoMigrate(&model.AIPluginUploadArchive{}); err != nil {
				t.Fatal(err)
			}
			r := repository.NewAIPluginRepository(db)
			first := plSave(t, r, "sample", "1.0.0")
			latest := plSave(t, r, "sample", "2.0.0")
			if err := r.SetPluginEnabled(ctx, "sample", false); err != nil {
				t.Fatal(err)
			}
			approval := fmt.Sprintf("sample@%d", latest)
			switch test.name {
			case "unconfirmed":
				approval = ""
			case "wrong-key":
				approval = "other@1"
			case "new-upload":
				plSave(t, r, "sample", "3.0.0")
			case "model":
				plModel(t, db, "m-a", "sample", "1.0.0")
			case "task":
				plTask(t, db, model.TaskRunning, first)
			case "rollback":
				if err := db.Exec("ALTER TABLE ai_plugin_versions ADD CONSTRAINT injected CHECK (created_by <> 0)").Error; err != nil {
					t.Fatal(err)
				}
			case "success":
				plTask(t, db, model.TaskSucceeded, first)
			}
			check := &aiconfigfake.Prechecker{ByCode: map[string]*provider.PrecheckResult{"builtin": {OK: true, Meta: json.RawMessage(`{"apiVersion":1,"key":"sample","name":"Sample","version":"2.0.0","auth":{"type":"bearer"},"endpoints":{"video":{"mode":"async"}}}`)}}}
			svc := service.NewAIPluginService(r, nil, nil, check, nil)
			register := func() ([]service.BuiltinRegistration, error) {
				return svc.RegisterBuiltinWithTakeover(ctx, [][]byte{[]byte("builtin")}, approval)
			}
			regs, err := register()
			p, readErr := r.GetPlugin(ctx, "sample")
			if readErr != nil || p.Enabled {
				t.Fatalf("停用状态被更改 %v", readErr)
			}
			var archives []model.AIPluginUploadArchive
			if e := db.Order("id").Find(&archives).Error; e != nil {
				t.Fatal(e)
			}
			if test.reason != "" {
				if err == nil || !strings.Contains(err.Error(), test.reason) || len(archives) > 0 || p.Source != model.PluginSourceUploaded {
					t.Fatalf("接管应被阻止并完整回滚 %v", err)
				}
				for _, id := range []uint64{first, latest} {
					if v, e := r.GetVersion(ctx, id); e != nil || v.Code != "export default {}" {
						t.Fatal("旧代码丢失")
					}
				}
				return
			}
			if err != nil || len(regs) != 1 || !regs[0].Registered || p.Source != model.PluginSourceBuiltin {
				t.Fatalf("应成功接管 %v", err)
			}
			if len(archives) != 2 || archives[0].ID != first || archives[1].ID != latest || !strings.Contains(string(archives[0].VersionJSON), "export default {}") {
				t.Fatal("旧版本未完整留档")
			}
			versions, e := r.ListVersions(ctx, "sample")
			if e != nil || len(versions) != 1 || versions[0].ID == latest || versions[0].CreatedBy != 0 {
				t.Fatalf("生效版本错误 %v", e)
			}
			if regs, e = register(); e != nil || len(regs) != 1 || regs[0].Registered {
				t.Fatalf("重复接管不幂等 %v", e)
			}
		})
	}
}
