package service

import (
	"context"
	"errors"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// checkCanvasStage 在写入前读原始存档，不走会同步旧短剧的 Get。写入时仍由仓储校验同一个 revision。
func (s *CanvasProjectService) checkCanvasStage(ctx context.Context, userID, id uint64, req *model.UpdateCanvasProjectReq) error {
	current, err := s.repo.GetByID(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrCanvasNotFound
	}
	if err != nil {
		return err
	}
	if current.CollaborationActive {
		return errcode.ErrCanvasCollaborationActive
	}
	if current.Revision != req.Revision {
		return errcode.ErrCanvasConflict
	}
	return checkStageChange(current.PayloadJSON, req.PayloadJSON)
}

func checkStageChange(before, after []byte) error {
	err := canvasdoc.CheckStage3DUpdate(before, after)
	if errors.Is(err, canvasdoc.ErrStage3DProtected) {
		return errcode.ErrCanvasConflict
	}
	if errors.Is(err, canvasdoc.ErrInvalid) {
		return errcode.ErrCanvasPayload
	}
	return err
}

func stageTransferError() error {
	return errcode.ErrCanvasPayload.WithText("errors.canvas.stageTransfer", "无法转移导演台场景，请检查存档版本和引用的素材。原画布已保留。", nil)
}
