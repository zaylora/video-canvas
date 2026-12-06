package repository

import (
	"context"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ProjectUploadOwner 校验当前编辑权限并返回计入空间的账号。
func (r *CanvasCollaborationRepository) ProjectUploadOwner(ctx context.Context, actor, canvas, epoch uint64) (uint64, error) {
	var owner uint64
	err := r.WithTx(ctx, func(tx *gorm.DB) error {
		project, _, err := lockEditableCollaboration(tx, canvas, actor, epoch)
		if err == nil {
			owner = project.UserID
		}
		return err
	})
	return owner, err
}

// CommitProjectUpload 复核会话并登记上传者可在该画布挂载的素材。
func (r *CanvasCollaborationRepository) CommitProjectUpload(ctx context.Context, actor, canvas, epoch uint64, asset *model.Asset) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		project, _, err := lockEditableCollaboration(tx, canvas, actor, epoch)
		if err != nil {
			return err
		}
		if asset.UserID != project.UserID {
			return ErrCanvasCollaborationSession
		}
		asset.CanvasUploadID, asset.CanvasUploadEpoch, asset.CanvasUploadActor = canvas, epoch, actor
		return tx.Create(asset).Error
	})
}
