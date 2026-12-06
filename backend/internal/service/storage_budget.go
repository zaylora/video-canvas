package service

import (
	"context"
	"errors"
	"math"
	"strconv"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// StorageBudget 返回容量预算和保存后的存储配置版本。
type StorageBudget struct {
	Bytes   uint64 `json:"budget_bytes,string"`
	Version int    `json:"version"`
}

// SetBucketBudget 按存储配置版本保存展示用的容量预算，零值表示清除。
func (s *StorageConfigService) SetBucketBudget(ctx context.Context, actorID, id uint64, version int, rawBytes string) (*StorageBudget, error) {
	bytes, err := strconv.ParseUint(rawBytes, 10, 63)
	if err != nil || version < 1 || version == math.MaxInt {
		return nil, errcode.ErrStorageInvalid
	}
	row, err := s.repo.GetByID(ctx, id)
	if err != nil {
		return nil, storageNotFound(err)
	}
	if row.RetiredAt != nil || row.Version != version {
		return nil, errcode.ErrStorageVersionConflict
	}
	if uint64(row.BudgetBytes) == bytes {
		return &StorageBudget{Bytes: bytes, Version: version}, nil
	}
	if err := s.repo.Update(ctx, id, version, map[string]any{"budget_bytes": bytes, "updated_by": actorID}); err != nil {
		if errors.Is(err, repository.ErrRevisionConflict) {
			return nil, errcode.ErrStorageVersionConflict
		}
		return nil, storageNotFound(err)
	}
	aiAudit(ctx, s.audit, actorID, model.AuditStorageUpdate, model.AuditTargetStorage, strconv.FormatUint(id, 10),
		map[string]any{"budget_bytes": strconv.FormatUint(bytes, 10), "previous_budget_bytes": strconv.FormatInt(row.BudgetBytes, 10)})
	return &StorageBudget{Bytes: bytes, Version: version + 1}, nil
}
