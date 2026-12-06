package repository

import (
	"context"
	"fmt"
	"maps"
	"slices"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

type storageQuotaOperation = model.StorageQuotaOperation
type storageQuotaReservation = model.StorageQuotaReservation

func lockStorageAccount(tx *gorm.DB, userID uint64) error {
	return translate(tx.Select("id").Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).First(&model.User{}, userID).Error)
}

func lockStorageOperation(tx *gorm.DB, key string) (storageQuotaOperation, error) {
	var operation storageQuotaOperation
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&operation, "key = ?", key).Error
	return operation, translate(err)
}

// Reserve 按稳定业务键为一个或多个归属账号原子预留额度。
func (r *StorageQuotaRepository) Reserve(ctx context.Context, key string, requested map[uint64]int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return r.reserve(tx, key, requested)
	})
}

func (r *StorageQuotaRepository) reserve(tx *gorm.DB, key string, requested map[uint64]int64) error {
	return r.reserveWithCoverage(tx, key, requested, nil)
}

type storageQuotaCovered struct {
	Bytes    int64
	PolicyID uint64
}

// StorageQuotaAccountError 记录容量不足的具体归属账号供服务端判断。
type StorageQuotaAccountError struct {
	UserID         uint64
	RequiredBytes  int64
	AvailableBytes int64
}

func (e *StorageQuotaAccountError) Error() string {
	return fmt.Sprintf("%s: account %d", ErrStorageQuotaExceeded, e.UserID)
}

func (e *StorageQuotaAccountError) Unwrap() error { return ErrStorageQuotaExceeded }

func (r *StorageQuotaRepository) reserveWithCoverage(tx *gorm.DB, key string, requested map[uint64]int64, coverage map[uint64]storageQuotaCovered) error {
	if key == "" || len(key) > 512 || len(requested) == 0 {
		return ErrStorageQuotaInvalid
	}
	for userID, bytes := range requested {
		if userID == 0 || bytes <= 0 {
			return ErrStorageQuotaInvalid
		}
	}
	operation := storageQuotaOperation{Key: key, State: "reserved", Request: requested}
	inserted := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&operation)
	if inserted.Error != nil {
		return inserted.Error
	}
	if inserted.RowsAffected == 0 {
		return checkReservationReplay(tx, key, requested)
	}
	return r.reserveAccounts(tx, key, requested, coverage)
}

func checkReservationReplay(tx *gorm.DB, key string, requested map[uint64]int64) error {
	operation, err := lockStorageOperation(tx, key)
	if err != nil {
		return err
	}
	if operation.State == "released" || !maps.Equal(operation.Request, requested) {
		return ErrRevisionConflict
	}
	return nil
}

func (r *StorageQuotaRepository) reserveAccounts(tx *gorm.DB, key string, requested map[uint64]int64, coverage map[uint64]storageQuotaCovered) error {
	ids := slices.Sorted(maps.Keys(requested))
	for _, id := range ids {
		if err := lockStorageAccount(tx, id); err != nil {
			return err
		}
	}
	now, err := storageQuotaNow(tx)
	if err != nil {
		return err
	}
	policy, err := activeStoragePolicy(tx, now)
	if err != nil {
		return err
	}
	rows := make([]storageQuotaReservation, 0, len(ids))
	for _, id := range ids {
		covered := coverage[id]
		if r.enforce && requested[id] > covered.Bytes {
			snapshot, err := r.snapshot(tx, id, policy, now)
			if err != nil {
				return err
			}
			if snapshot.Enforced && snapshot.AvailableBytes != nil && requested[id]-covered.Bytes > *snapshot.AvailableBytes {
				return &StorageQuotaAccountError{UserID: id, RequiredBytes: requested[id] - covered.Bytes, AvailableBytes: *snapshot.AvailableBytes}
			}
		}
		policyID := policy.ID
		if covered.Bytes >= requested[id] {
			policyID = covered.PolicyID
		}
		rows = append(rows, storageQuotaReservation{OperationKey: key, UserID: id, Bytes: requested[id], PolicyID: policyID})
	}
	return tx.Create(&rows).Error
}

func closeStorageOperation(tx *gorm.DB, operation storageQuotaOperation, state string) error {
	if operation.State == state {
		return nil
	}
	if operation.State != "reserved" {
		return ErrRevisionConflict
	}
	if err := tx.Where("operation_key = ?", operation.Key).Delete(&storageQuotaReservation{}).Error; err != nil {
		return err
	}
	return tx.Model(&operation).Updates(map[string]any{"state": state, "finished_at": gorm.Expr("clock_timestamp()")}).Error
}

// Release 结束已完成对象补偿的预留操作。
func (r *StorageQuotaRepository) Release(ctx context.Context, key string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		operation, err := lockStorageOperation(tx, key)
		if err != nil {
			return err
		}
		return closeStorageOperation(tx, operation, "released")
	})
}
