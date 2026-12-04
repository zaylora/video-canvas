package service_test

import (
	"context"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/service"
)

// 资产拆解第二步失败后，集已锁但提示词没写：概要要带待补标记，前端才有稳定的恢复入口。
// 失败任务本身不下发到 ActiveJobs（那是进行中列表），否则前端会重复画失败卡。
func TestDramaAssetPromptsPendingInSummary(t *testing.T) {
	ctx := context.Background()
	lockedAt := time.Now()
	ep := func(no int, locked bool) model.DramaEpisode {
		var at *time.Time
		if locked {
			at = &lockedAt
		}
		return model.DramaEpisode{
			BaseModel:    model.BaseModel{ID: uint64(no)},
			UserID:       7,
			DramaID:      1,
			No:           no,
			ScriptStatus: "ready",
			LockedAt:     at,
		}
	}
	job := func(id uint64, step, status string, episodes []int) model.DramaJob {
		return model.DramaJob{
			BaseModel: model.BaseModel{ID: id},
			UserID:    7,
			DramaID:   1,
			Step:      step,
			Status:    status,
			Episodes:  episodes,
		}
	}

	r := newDramaMemory()
	r.episodes = []model.DramaEpisode{ep(1, true), ep(2, true), ep(3, true), ep(4, true), ep(5, false)}
	r.jobs = []model.DramaJob{
		job(207, "breakdown", "succeeded", []int{1, 2, 3, 4, 5}),
		job(208, "asset_prompts", "failed", []int{1, 2, 5}),
		job(209, "asset_prompts", "succeeded", []int{2}),
		job(210, "asset_prompts", "queued", []int{3}),
	}
	s := service.NewDramaService(service.DramaDeps{Repo: r})

	view, err := s.Get(ctx, 7, 1)
	if err != nil {
		t.Fatal(err)
	}
	// 1：失败且没补上；2：失败后已补写；3：仍在排队；4：从未单独写提示词（拆解时已写完）；5：未锁集
	want := map[int]bool{1: true, 2: false, 3: false, 4: false, 5: false}
	if len(view.Episodes) != len(want) {
		t.Fatalf("集数不符：%d", len(view.Episodes))
	}
	for _, e := range view.Episodes {
		if e.AssetPromptsPending != want[e.No] {
			t.Errorf("第%d集 AssetPromptsPending=%v，期望 %v", e.No, e.AssetPromptsPending, want[e.No])
		}
	}
	if len(view.ActiveJobs) != 1 || view.ActiveJobs[0].Step != "asset_prompts" {
		t.Fatalf("ActiveJobs 仍只放进行中任务：%+v", view.ActiveJobs)
	}
}
