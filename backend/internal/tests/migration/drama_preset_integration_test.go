package migration_test

import (
	"context"
	"errors"
	"io/fs"
	"sync"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/migration"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/migrations"
)

func TestDramaPresetMigrationSeedsOriginalsAndDoesNotOverwriteEdits(t *testing.T) {
	db := isolatedDB(t)
	ctx := context.Background()
	// 模拟 0048 之前的老库：预设表还不存在。因此排除 0048（建表与播种），
	// 也排除所有依赖这张表的后续迁移（0079 更新默认正文、0099 提示词语言维度）——它们在这里跑会因缺表失败，
	// 或被记成"已执行"而在后面真正的升级里被跳过。
	if err := migration.Run(ctx, db, migration.Options{FS: migrationsExcept(t, "0048_", "0079_", "0098_", "0099_"), Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	svc := service.NewDramaService(service.DramaDeps{Presets: repository.NewDramaPromptPresetRepository(db)})
	groups, err := svc.PromptPresetCatalog(ctx, true)
	// 每个环节中英文各一组：六环节 × 两种语言。
	if err != nil || len(groups) != len(service.DramaPromptSteps)*len(drama.PromptLanguages) {
		t.Fatalf("groups=%+v err=%v", groups, err)
	}
	for _, group := range groups {
		want := drama.PromptBodyLang(service.DramaPromptPages(group.Step)[0], group.Language)
		if len(group.Items) != 1 || group.DefaultID != group.Items[0].ID || group.Items[0].Status != "enabled" || group.Items[0].Body != want {
			t.Fatalf("默认模板不等于当前内置正文：%s/%s", group.Step, group.Language)
		}
	}
	plan := groups[0].Items[0]
	planID, _ := idcodec.Decode(plan.ID)
	if _, err = svc.SavePromptPreset(ctx, 7, planID, "plan", model.SaveDramaPromptPresetReq{Name: "改过的默认", Body: "保留后台正文", Revision: plan.Revision}); err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	script, err := fs.ReadFile(migrations.FS, "0099_drama_prompt_language.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Exec(string(script)).Error; err != nil {
		t.Fatal(err)
	}
	groups, err = svc.PromptPresetCatalog(ctx, true)
	if err != nil || len(groups[0].Items) != 1 || groups[0].Items[0].Body != "保留后台正文" {
		t.Fatalf("重跑不应覆盖或插入另一条默认：%v %v", groups, err)
	}
}

func TestDramaPresetConcurrentDefaultAndDisable(t *testing.T) {
	db := isolatedDB(t)
	runReal(t, db)
	svc := service.NewDramaService(service.DramaDeps{Presets: repository.NewDramaPromptPresetRepository(db)})
	ctx := context.Background()
	item, err := svc.SavePromptPreset(ctx, 7, 0, "plan", model.SaveDramaPromptPresetReq{Name: "快节奏", Body: "写得紧凑"})
	if err != nil || item.Status != "disabled" {
		t.Fatalf("新建必须停用：%+v %v", item, err)
	}
	presetID, _ := idcodec.Decode(item.ID)
	if _, err = svc.SetPromptPresetState(ctx, 7, presetID, "plan", model.UpdateDramaPromptPresetStateReq{Action: "default", Revision: 1}); !errors.Is(err, errcode.ErrDramaPresetInactive) {
		t.Fatalf("不能把停用项设为默认：%v", err)
	}
	item, err = svc.SetPromptPresetState(ctx, 7, presetID, "plan", model.UpdateDramaPromptPresetStateReq{Action: "enable", Revision: item.Revision})
	if err != nil {
		t.Fatal(err)
	}
	assertPresetRace(t, svc, presetID, item.Revision)
	groups, err := svc.PromptPresetCatalog(ctx, false)
	if err != nil || len(groups) != len(service.DramaPromptSteps)*len(drama.PromptLanguages) || groups[0].DefaultID == "" || groups[0].Items[0].ID != groups[0].DefaultID || groups[0].Items[0].Body != "" {
		t.Fatalf("目录不变量或普通目录暴露正文：%v %v", groups, err)
	}
	var audits int64
	if err = db.Model(&model.AdminAuditLog{}).Where("target_type = ? AND target_id = ?", "drama_preset", presetID).Count(&audits).Error; err != nil || audits != 3 {
		t.Fatalf("创建、启用、并发获胜操作各一条审计，got %d: %v", audits, err)
	}
}

func assertPresetRace(t *testing.T, svc *service.DramaService, presetID uint64, revision int) {
	t.Helper()
	start := make(chan struct{})
	results := make(chan error, 2)
	var ready sync.WaitGroup
	for _, request := range []model.UpdateDramaPromptPresetStateReq{{Action: "default", Revision: 1}, {Action: "disable", Revision: revision}} {
		ready.Go(func() {
			<-start
			_, err := svc.SetPromptPresetState(context.Background(), 7, presetID, "plan", request)
			results <- err
		})
	}
	close(start)
	ready.Wait()
	success := 0
	for range 2 {
		switch err := <-results; {
		case err == nil:
			success++
		case errors.Is(err, errcode.ErrDramaPresetDefault), errors.Is(err, errcode.ErrDramaPresetInactive):
		default:
			t.Fatalf("意外的并发结果：%v", err)
		}
	}
	if success != 1 {
		t.Fatalf("并发写必须只成功一个，实际 %d", success)
	}
}

// 先用老库写入真实的运营数据，再升级语言维度。升级后才改模板，无法发现启动时的覆盖。
func TestDramaLanguageUpgradePreservesPresetsAndSnapshots(t *testing.T) {
	db := isolatedDB(t)
	before := migrationsExcept(t, "0098_", "0099_")
	if err := migration.Run(context.Background(), db, migration.Options{FS: before, Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`
		INSERT INTO drama_prompt_presets(step, name, body, status, updated_by)
			SELECT step, '另存旧分镜', body, 'enabled', 7 FROM drama_prompt_presets WHERE step = 'video';
		UPDATE drama_prompt_presets SET body = step || ' 管理员改写', revision = 5, updated_by = 7
			WHERE step IN ('scripts', 'video') AND name = '标准版';
		INSERT INTO drama_prompt_presets(step, name, body, status, revision, updated_by) VALUES
			('scripts', '另建默认', '自定义剧本', 'enabled', 7, 8),
			('video', '停用模板', '自定义分镜', 'disabled', 4, 9),
			('video', '归档模板', '已归档分镜', 'archived', 8, 9);
		UPDATE drama_prompt_preset_groups SET revision = 3,
			default_id = (SELECT id FROM drama_prompt_presets WHERE name = '另建默认')
			WHERE step = 'scripts';
		UPDATE drama_prompt_preset_groups SET revision = 2,
			default_id = (SELECT id FROM drama_prompt_presets WHERE name = '另存旧分镜')
			WHERE step = 'video';
		INSERT INTO drama_prompts(user_id, step, name, bodies) VALUES (7, 'video', '个人模板', '{"storyboard":"个人正文"}');
		INSERT INTO drama_projects(user_id, canvas_project_id, title, source_text, style_key, prompt_settings)
			VALUES (7, 1, '旧项目', '原文', 'custom', '{"video":{"source":"preset","bodies":{"storyboard":"旧项目正文"}}}');
		INSERT INTO drama_jobs(drama_id, user_id, step, status, config_snapshot)
			SELECT id, user_id, 'storyboard', 'queued', '{"prompt":{"source":"preset","bodies":{"storyboard":"入队正文"}}}'
			FROM drama_projects;
	`).Error; err != nil {
		t.Fatal(err)
	}
	// 比较所有旧列，涵盖正文、修订号、修改人、时间戳、状态和默认指针；仅允许新增语言列和英文行。
	snapshot := func() string {
		t.Helper()
		var value string
		if err := db.Raw(`
			SELECT jsonb_build_array(
				(SELECT jsonb_agg(to_jsonb(p) - 'language' ORDER BY id) FROM drama_prompt_presets p
					WHERE coalesce(to_jsonb(p)->>'language', 'zh') = 'zh'),
				(SELECT jsonb_agg(to_jsonb(g) - 'language' ORDER BY step) FROM drama_prompt_preset_groups g
					WHERE coalesce(to_jsonb(g)->>'language', 'zh') = 'zh'),
				(SELECT to_jsonb(p) - 'language' FROM drama_prompts p),
				(SELECT prompt_settings FROM drama_projects), (SELECT config_snapshot FROM drama_jobs)
			)::text`).Scan(&value).Error; err != nil {
			t.Fatal(err)
		}
		return value
	}
	want := snapshot()
	runReal(t, db)
	if snapshot() != want {
		t.Fatal("升级改写了旧预设、默认指针、个人提示词或项目与任务快照")
	}
	// 非管理端取默认正文时也要带上编辑人，否则管理员保留的旧版原文会被误判为种子。
	svc := service.NewDramaService(service.DramaDeps{Presets: repository.NewDramaPromptPresetRepository(db)})
	templates, err := svc.PromptTemplates(context.Background(), drama.LanguageZH)
	if err != nil {
		t.Fatal(err)
	}
	var oldVideo string
	if err := db.Raw("SELECT body FROM drama_prompt_presets WHERE name = '另存旧分镜'").Scan(&oldVideo).Error; err != nil {
		t.Fatal(err)
	}
	for _, tmpl := range templates {
		if tmpl.Step == "video" && tmpl.Pages[0].Body != oldVideo {
			t.Fatal("管理员另存的分镜模板不应自动更新")
		}
	}
	runReal(t, db)
	if snapshot() != want {
		t.Fatal("重复启动改写了旧数据")
	}
}
