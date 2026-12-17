package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// DramaCanvasImportEnqueuer 发起与业务收据一起提交的后台任务。
type DramaCanvasImportEnqueuer interface {
	EnqueueDramaCanvasImportTx(context.Context, *sql.Tx, uint64) error
}

// DramaCanvasImportSnapshot exposes only the repository operations needed inside a read snapshot.
type DramaCanvasImportSnapshot interface {
	SourceText(context.Context, uint64, uint64) (string, error)
	Accept(context.Context, *model.DramaCanvasImport) error
	Assets(context.Context, uint64, []uint64, bool) ([]model.Asset, error)
}

// DramaCanvasImportRepository 负责短剧快照读取、收据与独立画布的持久化。
type DramaCanvasImportRepository struct {
	db  *gorm.DB
	enq DramaCanvasImportEnqueuer
}

// NewDramaCanvasImportRepository 创建短剧转画布仓储。
func NewDramaCanvasImportRepository(db *gorm.DB) *DramaCanvasImportRepository {
	return &DramaCanvasImportRepository{db: db}
}

// CheckSource checks ownership without loading the source text.
func (repo *DramaCanvasImportRepository) CheckSource(ctx context.Context, userID, dramaID uint64) error {
	var row model.DramaProject
	return translate(repo.db.WithContext(ctx).Select("id").Where("user_id = ?", userID).First(&row, dramaID).Error)
}

// SourceText 只在整剧导入中读取原始文稿。
func (repo *DramaCanvasImportRepository) SourceText(ctx context.Context, userID, dramaID uint64) (string, error) {
	var row model.DramaProject
	err := repo.db.WithContext(ctx).Select("source_text").Where("user_id = ?", userID).First(&row, dramaID).Error
	return row.SourceText, translate(err)
}

// CanvasExists reports whether the current owner still has the ordinary canvas.
func (repo *DramaCanvasImportRepository) CanvasExists(ctx context.Context, userID, canvasID uint64) bool {
	var row model.CanvasProject
	return repo.db.WithContext(ctx).Select("id").Where("user_id = ? AND drama_id IS NULL", userID).First(&row, canvasID).Error == nil
}

// SetEnqueuer 在应用启动时绑定后台队列。
func (repo *DramaCanvasImportRepository) SetEnqueuer(enq DramaCanvasImportEnqueuer) { repo.enq = enq }

// Snapshot 在同一个一致读视图里读取创作数据，可同时受理新任务。
func (repo *DramaCanvasImportRepository) Snapshot(ctx context.Context, readOnly bool, fn func(DramaCanvasImportSnapshot, DramaTx) error) error {
	return repo.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return fn(&DramaCanvasImportRepository{db: tx, enq: repo.enq}, NewDramaRepository(tx))
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: readOnly})
}

// ByKey 查询当前用户的请求收据，不加载快照。找不到返回 ErrNotFound。
func (repo *DramaCanvasImportRepository) ByKey(ctx context.Context, userID uint64, key string) (*model.DramaCanvasImport, error) {
	var row model.DramaCanvasImport
	err := repo.db.WithContext(ctx).Omit("snapshot", "asset_ids").Where("user_id = ? AND request_key = ?", userID, key).First(&row).Error
	return &row, translate(err)
}

// List 查询当前用户从指定短剧创建的最近收据，并检查目标画布仍对其可见。
func (repo *DramaCanvasImportRepository) List(ctx context.Context, userID, dramaID, jobID uint64) ([]model.DramaCanvasImport, error) {
	var rows []model.DramaCanvasImport
	query := repo.db.WithContext(ctx).Where("user_id = ? AND drama_id = ?", userID, dramaID)
	if jobID != 0 {
		query = query.Where("id = ?", jobID)
	}
	err := query.Omit("snapshot", "asset_ids").Order("id DESC").Limit(30).Find(&rows).Error
	return rows, err
}

// Origin 根据归属和独立画布反查导入收据。找不到返回 ErrNotFound。
func (repo *DramaCanvasImportRepository) Origin(ctx context.Context, userID, canvasID uint64) (*model.DramaCanvasImport, error) {
	var row model.DramaCanvasImport
	err := repo.db.WithContext(ctx).Omit("snapshot", "asset_ids").Where("user_id = ? AND canvas_id = ? AND status = 'succeeded'", userID, canvasID).First(&row).Error
	return &row, translate(err)
}

// Accept 在受理事务中插入唯一收据与队列任务，发生并发冲突时供调用方重新查询同键收据。
func (repo *DramaCanvasImportRepository) Accept(ctx context.Context, row *model.DramaCanvasImport) error {
	if err := repo.db.WithContext(ctx).Create(row).Error; err != nil {
		if isUniqueViolation(err) {
			return ErrDuplicate
		}
		return err
	}
	conn, ok := repo.db.Statement.ConnPool.(*sql.Tx)
	if !ok || repo.enq == nil {
		return errors.New("短剧转画布队列未就绪")
	}
	return repo.enq.EnqueueDramaCanvasImportTx(ctx, conn, row.ID)
}

// Assets 查询指定素材中的自有和有效官方素材。发布时锁住素材行，避免同步删除造成悬空引用。
func (repo *DramaCanvasImportRepository) Assets(ctx context.Context, userID uint64, ids []uint64, lock bool) ([]model.Asset, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []model.Asset
	query := repo.db.WithContext(ctx).Where("id IN ? AND (user_id = ? OR (user_id = 0 AND source = ?))", ids, userID, model.AssetSourceOfficial)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	err := query.Order("id ASC").Find(&rows).Error
	return rows, err
}

// Publish 在同一事务锁收据、校验归属与素材、创建普通画布并提交结果。
func (repo *DramaCanvasImportRepository) Publish(ctx context.Context, jobID uint64, staleCode int) error {
	return repo.db.WithContext(ctx).Transaction(func(db *gorm.DB) error {
		var job model.DramaCanvasImport
		if err := db.Clauses(clause.Locking{Strength: "UPDATE"}).First(&job, jobID).Error; err != nil {
			return translate(err)
		}
		if job.Status == "succeeded" || job.Status == "failed" {
			return nil
		}
		valid, err := checkDramaImportPublish(ctx, db, &job)
		if err != nil {
			return err
		}
		if !valid {
			return finishDramaImport(db, job.ID, nil, staleCode)
		}
		canvas := &model.CanvasProject{UserID: job.UserID, Title: job.Title, PayloadJSON: job.Snapshot, Revision: 1}
		if err := NewCanvasTransferRepository(db).CreateCanvas(ctx, canvas); err != nil {
			return err
		}
		return finishDramaImport(db, job.ID, &canvas.ID, 0)
	})
}

func checkDramaImportPublish(ctx context.Context, db *gorm.DB, job *model.DramaCanvasImport) (bool, error) {
	if _, err := NewDramaRepository(db).Project(ctx, job.UserID, job.DramaID, true); err != nil {
		if errors.Is(err, ErrNotFound) {
			return false, nil
		}
		return false, err
	}
	var ids []uint64
	if err := json.Unmarshal(job.AssetIDs, &ids); err != nil {
		return false, err
	}
	rows, err := NewDramaCanvasImportRepository(db).Assets(ctx, job.UserID, ids, true)
	return len(rows) == len(ids), err
}

// FailIfQueued 持久化重试耗尽的失败。成功或已终止的收据不受影响。
func (repo *DramaCanvasImportRepository) FailIfQueued(ctx context.Context, jobID uint64, code int) error {
	return finishDramaImport(repo.db.WithContext(ctx), jobID, nil, code)
}

func finishDramaImport(db *gorm.DB, jobID uint64, canvasID *uint64, errorCode int) error {
	status := "succeeded"
	if canvasID == nil {
		status = "failed"
	}
	return db.Model(&model.DramaCanvasImport{}).Where("id = ? AND status = 'queued'", jobID).
		Updates(map[string]any{"status": status, "canvas_id": canvasID, "error_code": errorCode, "snapshot": nil, "asset_ids": nil}).Error
}
