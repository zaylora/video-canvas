package agent_test

import (
	"context"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	. "video-canvas/internal/service/agent"
)

// 精确模拟读库完成后、目录回填前管理员停用技能，避免依赖线程调度。
type changingSkillRepo struct {
	*memSkillRepo
	afterRead func()
}

func (r *changingSkillRepo) ListEnabled(ctx context.Context) ([]repository.EnabledSkill, error) {
	out, err := r.memSkillRepo.ListEnabled(ctx)
	if fn := r.afterRead; fn != nil {
		r.afterRead = nil
		fn()
	}
	return out, err
}

func TestSkillVisibilityInvalidationDuringRead(t *testing.T) {
	ctx := context.Background()
	e := newSkillEnv(t)
	mustConfirm(t, e, 1, standardPkg(t, "demo", "正文"))
	r := &changingSkillRepo{memSkillRepo: e.repo}
	svc := NewSkillService(r, memStores{e.store}, e.audit, SkillOptions{})
	if _, err := svc.SetEnabled(ctx, 1, "demo", true); err != nil {
		t.Fatal(err)
	}
	r.afterRead = func() {
		if _, err := svc.SetEnabled(ctx, 1, "demo", false); err != nil {
			t.Fatal(err)
		}
	}
	if found, err := svc.Has(ctx, "demo"); err != nil || found {
		t.Errorf("停用发生在查询期间，应丢弃旧目录：%v %v", found, err)
	}
	if found, err := svc.Has(ctx, "demo"); err != nil || found {
		t.Errorf("旧目录不得回填缓存：%v %v", found, err)
	}
}

func TestSkillVisibilityPinnedReads(t *testing.T) {
	for _, scenario := range []string{"仅短剧", "无生效版本", "生效版本未就绪"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := context.Background()
			e := newSkillEnv(t)
			mustConfirm(t, e, 1, standardPkg(t, "demo", "正文"))
			if _, err := e.svc.SetEnabled(ctx, 1, "demo", true); err != nil {
				t.Fatal(err)
			}
			c, err := e.svc.ReadSkill(ctx, "demo", 0)
			if err != nil {
				t.Fatal(err)
			}
			if scenario == "仅短剧" {
				if _, err = e.svc.SetDramaSteps(ctx, 1, "demo", []string{"assets"}); err != nil {
					t.Fatal(err)
				}
				if _, err = e.svc.SetEnabled(ctx, 1, "demo", false); err != nil {
					t.Fatal(err)
				}
				if _, err = e.svc.DramaSkill(ctx, "demo", "assets"); err != nil {
					t.Fatal(err)
				}
			} else {
				sk, err := e.repo.GetSkill(ctx, "demo")
				if err != nil {
					t.Fatal(err)
				}
				if err = e.repo.update(sk.ID, func(s *model.AgentSkill) {
					s.ActiveVersion = nil
					if scenario == "生效版本未就绪" {
						next := 2
						s.ActiveVersion = &next
					}
				}); err != nil {
					t.Fatal(err)
				}
			}
			if ok, err := e.svc.Has(ctx, "demo"); err != nil || ok {
				t.Fatalf("目录不应包含此技能：%v %v", ok, err)
			}
			list, err := e.svc.Search(ctx, "demo")
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range list {
				if item.Name == "demo" {
					t.Error("检索不应返回此技能")
				}
			}
			for _, pin := range []uint64{0, c.VersionID} {
				if _, err = e.svc.ReadSkill(ctx, "demo", pin); codeOf(err) != 61004 {
					t.Errorf("正文应不可见，pin=%d err=%v", pin, err)
				}
				if _, _, err = e.svc.ReadSkillFile(ctx, "demo", "references/a.md", pin); codeOf(err) != 61004 {
					t.Errorf("附件应不可见，pin=%d err=%v", pin, err)
				}
			}
		})
	}
}
