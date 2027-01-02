package service_test

import (
	"context"
	"errors"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type fakeDramaCanvasImportRepository struct {
	publishErr error
	failedCode int
}

func (fake *fakeDramaCanvasImportRepository) Snapshot(context.Context, bool, func(repository.DramaCanvasImportSnapshot, repository.DramaTx) error) error {
	return nil
}

func (*fakeDramaCanvasImportRepository) ByKey(context.Context, uint64, string) (*model.DramaCanvasImport, error) {
	return nil, repository.ErrNotFound
}

func (*fakeDramaCanvasImportRepository) List(context.Context, uint64, uint64, uint64) ([]model.DramaCanvasImport, error) {
	return nil, nil
}

func (*fakeDramaCanvasImportRepository) Origin(context.Context, uint64, uint64) (*model.DramaCanvasImport, error) {
	return nil, repository.ErrNotFound
}

func (*fakeDramaCanvasImportRepository) CheckSource(context.Context, uint64, uint64) error {
	return nil
}

func (*fakeDramaCanvasImportRepository) CanvasExists(context.Context, uint64, uint64) bool {
	return true
}

func (fake *fakeDramaCanvasImportRepository) Publish(context.Context, uint64, int) error {
	return fake.publishErr
}

func (fake *fakeDramaCanvasImportRepository) FailIfQueued(_ context.Context, _ uint64, code int) error {
	fake.failedCode = code
	return nil
}

func TestDramaCanvasImportServiceFinalFailureMarksQueuedReceipt(t *testing.T) {
	publishErr := errors.New("publish failed")
	repo := &fakeDramaCanvasImportRepository{publishErr: publishErr}
	importService := service.NewDramaCanvasImportService(repo, "test-secret", func(id string) string { return id })

	err := importService.HandleDramaCanvasImport(context.Background(), 7, true)
	if !errors.Is(err, publishErr) {
		t.Fatalf("expected publish error, got %v", err)
	}
	if repo.failedCode != errcode.ErrDramaImportFailed.Code {
		t.Fatalf("failure code = %d, want %d", repo.failedCode, errcode.ErrDramaImportFailed.Code)
	}
}

func TestDramaCanvasImportServiceRetryDoesNotFinalizeFailure(t *testing.T) {
	repo := &fakeDramaCanvasImportRepository{publishErr: errors.New("temporary publish failure")}
	importService := service.NewDramaCanvasImportService(repo, "test-secret", func(id string) string { return id })

	if err := importService.HandleDramaCanvasImport(context.Background(), 7, false); !errors.Is(err, repo.publishErr) {
		t.Fatalf("expected publish error, got %v", err)
	}
	if repo.failedCode != 0 {
		t.Fatalf("retry marked the receipt failed with code %d", repo.failedCode)
	}
}
