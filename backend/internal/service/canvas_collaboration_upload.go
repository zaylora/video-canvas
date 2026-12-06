package service

import (
	"context"
	"errors"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
)

// UploadProjectMedia 将新文件保存到协作画布所有者的空间。
func (s *CanvasCollaborationService) UploadProjectMedia(ctx context.Context, actor, canvas, epoch uint64, in UploadInput) (*model.AssetView, error) {
	if s.drafts == nil {
		return nil, errcode.ErrCanvasCollaborationDisabled
	}
	work, cancel := context.WithTimeout(ctx, canvasMediaStageTimeout)
	defer cancel()
	owner, err := s.repo.ProjectUploadOwner(work, actor, canvas, epoch)
	if err != nil {
		return nil, collaborationError(err)
	}
	asset, err := s.drafts.StageCanvasMedia(work, owner, in, func(*model.Asset) error {
		_, err := s.repo.ProjectUploadOwner(work, actor, canvas, epoch)
		return err
	})
	if err != nil {
		if owner != actor {
			err = redactStorageQuotaError(err, errcode.ErrProjectStorageQuotaExceeded)
		}
		return nil, collaborationError(err)
	}
	if err := s.repo.CommitProjectUpload(work, actor, canvas, epoch, asset); err != nil {
		if cleanupErr := s.drafts.DeleteStagedObject(work, asset.StorageID, asset.StorageKey); cleanupErr != nil {
			return nil, collaborationError(errors.Join(err, cleanupErr))
		}
		return nil, collaborationError(err)
	}
	if actor == owner {
		return assetView(asset, s.drafts.FileURL(asset.StorageKey)), nil
	}
	return assetView(asset, "/api/v1/canvas-media/"+idcodec.Encode(canvas)+"/"+idcodec.Encode(asset.ID)), nil
}
