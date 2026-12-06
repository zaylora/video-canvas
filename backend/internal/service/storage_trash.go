package service

import (
	"context"
	"slices"
	"strconv"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
)

// StorageTrash 读取本人的回收站并编码作品 ID。
func (s *StorageLifecycleService) StorageTrash(ctx context.Context, owner uint64, filter model.StorageTrashFilter) (model.StorageTrashPage, error) {
	page, err := s.repo.StorageTrash(ctx, owner, filter)
	encodeTrashItems(page.Items)
	return page, lifecycleError(err)
}

func encodeTrashItems(items []model.StorageTrashItem) {
	for index := range items {
		item := &items[index]
		item.ID = strconv.FormatUint(item.ResourceID, 10)
		if item.Kind != "canvas" && item.Kind != "drama" {
			continue
		}
		rawID := item.ID
		item.ID = idcodec.Encode(item.ResourceID)
		decoded, valid := idcodec.Decode(item.Title)
		if item.Title == rawID || valid && decoded == item.ResourceID {
			item.Title = "未命名画布"
			if item.Kind == "drama" {
				item.Title = "未命名短剧"
			}
		}
	}
}

// PrepareTrashPurge 生成回收站的永久删除确认清单。
func (s *StorageLifecycleService) PrepareTrashPurge(ctx context.Context, owner uint64, ids []uint64, all bool, projects []model.StorageTrashProjectKey) (model.StorageCleanupPreview, error) {
	count := len(ids) + len(projects)
	if owner == 0 || all && count != 0 || !all && (count == 0 || count > 100) {
		return model.StorageCleanupPreview{}, errcode.ErrInvalidParams
	}
	slices.Sort(ids)
	preview, err := s.repo.PrepareTrashPurge(ctx, owner, slices.Compact(ids), all, projects...)
	encodeTrashItems(preview.Projects)
	return preview, lifecycleError(err)
}

// StorageTrashReceipt 返回本次删除的实际空间回执。
func (s *StorageLifecycleService) StorageTrashReceipt(ctx context.Context, owner uint64, id string) (model.StorageTrashReceipt, error) {
	result, err := s.repo.StorageTrashReceipt(ctx, owner, id)
	return result, lifecycleError(err)
}
