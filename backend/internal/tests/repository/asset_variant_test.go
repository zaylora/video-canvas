package repository_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

// variantQueue 记录事务内的入队调用，可注入失败。
type variantQueue struct {
	err error
	ids []uint64
}

func (q *variantQueue) EnqueueAssetVariantTx(_ context.Context, _ *sql.Tx, id uint64) error {
	q.ids = append(q.ids, id)
	return q.err
}

func TestAssetVariantRepository_CreatePending(t *testing.T) {
	db := isolatedDB(t, &model.AssetVariant{})
	repo := repository.NewAssetVariantRepository(db)
	ctx := context.Background()
	newRow := func() *model.AssetVariant {
		return &model.AssetVariant{AssetID: 5, Variant: model.AssetVariantPoster, Status: model.AssetVariantPending, StorageID: 2}
	}
	count := func() int64 {
		var n int64
		db.Model(&model.AssetVariant{}).Count(&n)
		return n
	}

	t.Run("入队失败时记录一并回滚", func(t *testing.T) {
		queue := &variantQueue{err: errors.New("queue down")}
		if err := repo.CreatePending(ctx, newRow(), queue); err == nil {
			t.Fatal("入队失败应返回错误")
		}
		if count() != 0 {
			t.Fatal("没有 job 的变体记录不能留在库里")
		}
	})

	t.Run("记录与入队同一事务，入队拿到新记录的 id", func(t *testing.T) {
		queue := &variantQueue{}
		row := newRow()
		if err := repo.CreatePending(ctx, row, queue); err != nil {
			t.Fatal(err)
		}
		if row.ID == 0 || len(queue.ids) != 1 || queue.ids[0] != row.ID || count() != 1 {
			t.Fatalf("row=%+v queued=%v count=%d", row, queue.ids, count())
		}
	})

	t.Run("重复创建返回已有记录；未完成的会再入队，River 唯一约束去重", func(t *testing.T) {
		first := newRow()
		queue := &variantQueue{}
		if err := repo.CreatePending(ctx, first, queue); err != nil {
			t.Fatal(err)
		}
		if first.ID == 0 || len(queue.ids) != 1 || queue.ids[0] != first.ID || count() != 1 {
			t.Fatalf("应复用已有记录：row=%+v queued=%v count=%d", first, queue.ids, count())
		}
	})

	t.Run("已完成的记录不再入队", func(t *testing.T) {
		if err := db.Model(&model.AssetVariant{}).Where("asset_id = 5").Update("status", model.AssetVariantReady).Error; err != nil {
			t.Fatal(err)
		}
		queue := &variantQueue{}
		row := newRow()
		if err := repo.CreatePending(ctx, row, queue); err != nil {
			t.Fatal(err)
		}
		if row.Status != model.AssetVariantReady || len(queue.ids) != 0 {
			t.Fatalf("ready 不应重复入队：%+v queued=%v", row, queue.ids)
		}
	})

	t.Run("不需要本地预生成的记录只落库，不入队", func(t *testing.T) {
		queue := &variantQueue{}
		row := &model.AssetVariant{AssetID: 6, Variant: model.AssetVariantThumb, Status: model.AssetVariantNotNeeded, StorageID: 2}
		if err := repo.CreatePending(ctx, row, queue); err != nil {
			t.Fatal(err)
		}
		if row.ID == 0 || len(queue.ids) != 0 {
			t.Fatalf("row=%+v queued=%v", row, queue.ids)
		}
	})
}

func TestAssetVariantReactivationAndCleanup(t *testing.T) {
	db := isolatedDB(t, &model.AssetVariant{})
	repo := repository.NewAssetVariantRepository(db)
	ctx := t.Context()
	queue := &variantQueue{}
	row := func(variant, status string) *model.AssetVariant {
		return &model.AssetVariant{AssetID: 5, StorageID: 2, Variant: variant, Status: status}
	}
	if err := repo.CreatePending(ctx, row("thumb", model.AssetVariantNotNeeded), queue); err != nil {
		t.Fatal(err)
	}
	queue.err = errors.New("offline")
	if err := repo.CreatePending(ctx, row("thumb", model.AssetVariantPending), queue); err == nil {
		t.Error("厂商停用后的补图任务入队失败应回滚")
	}
	var prior model.AssetVariant
	if err := repo.Get(ctx, 5, "thumb", &prior); err != nil || prior.Status != model.AssetVariantNotNeeded {
		t.Fatalf("失败回滚不完整：%v %+v", err, prior)
	}
	// 失败桩记录的是入队尝试，事务回滚后用新的队列统计成功任务。
	queue = &variantQueue{}
	activated := row("thumb", model.AssetVariantPending)
	if err := repo.CreatePending(ctx, activated, queue); err != nil || len(queue.ids) != 1 || activated.ID != prior.ID || activated.Status != model.AssetVariantPending {
		t.Fatalf("厂商停用后应重新入队：err=%v row=%+v", err, activated)
	}
	if err := repo.CreatePending(ctx, row("overview", model.AssetVariantPending), queue); err != nil || len(queue.ids) != 2 || queue.ids[0] == queue.ids[1] {
		t.Fatalf("两档应有独立任务：%v %v", err, queue.ids)
	}
	if err := repo.DeleteByAsset(ctx, 5); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"thumb", "overview"} {
		var current model.AssetVariant
		if err := repo.Get(ctx, 5, kind, &current); !errors.Is(err, repository.ErrNotFound) {
			t.Fatalf("删除后不应遗留 %s：%v", kind, err)
		}
	}
}
