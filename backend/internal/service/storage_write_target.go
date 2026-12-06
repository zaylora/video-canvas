package service

import (
	"context"

	"video-canvas/internal/storage"
)

type storageWriteTargetKey struct{}

type generationStorageTarget interface {
	GenerationStorageTarget(context.Context, uint64, uint64) (uint64, uint64, error)
}

func withStorageWriteTarget(ctx context.Context, id uint64) context.Context {
	if id == 0 {
		return ctx
	}
	return context.WithValue(ctx, storageWriteTargetKey{}, id)
}

func (s *AssetService) writeTarget(ctx context.Context) (*storage.Handle, error) {
	if id, ok := ctx.Value(storageWriteTargetKey{}).(uint64); ok {
		return s.stores.Get(ctx, id)
	}
	return s.stores.Default(ctx)
}

func (s *AssetService) generationStorageContext(ctx context.Context, userID, taskID uint64) (context.Context, uint64, error) {
	repo, ok := s.repo.(generationStorageTarget)
	if !ok || taskID == 0 {
		return ctx, userID, nil
	}
	id, owner, err := repo.GenerationStorageTarget(ctx, userID, taskID)
	return withStorageWriteTarget(ctx, id), owner, err
}
