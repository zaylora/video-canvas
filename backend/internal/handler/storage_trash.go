package handler

import (
	"strconv"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
)

// StorageTrash 返回统一的个人回收站列表。
func (h *StorageLifecycleHandler) StorageTrash(c *gin.Context) {
	var filter model.StorageTrashFilter
	if BindQuery(c, &filter) {
		page, err := h.svc.StorageTrash(c.Request.Context(), currentUserID(c), filter)
		lifecycleResult(c, page, err)
	}
}

// PrepareTrashPurge 返回本次确切的永久删除范围。
func (h *StorageLifecycleHandler) PrepareTrashPurge(c *gin.Context) {
	var body struct {
		All      bool                           `json:"all"`
		IDs      []string                       `json:"ids" binding:"max=100"`
		Projects []model.StorageTrashProjectKey `json:"projects" binding:"max=100,dive"`
	}
	if !BindJSON(c, &body) {
		return
	}
	ids := make([]uint64, 0, len(body.IDs))
	for _, raw := range body.IDs {
		id, err := strconv.ParseUint(raw, 10, 63)
		if err != nil || id == 0 {
			response.Fail(c, errcode.ErrInvalidParams)
			return
		}
		ids = append(ids, id)
	}
	result, err := h.svc.PrepareTrashPurge(c.Request.Context(), currentUserID(c), ids, body.All, body.Projects)
	lifecycleResult(c, result, err)
}

// StorageTrashReceipt 返回当前用户本次删除的回执。
func (h *StorageLifecycleHandler) StorageTrashReceipt(c *gin.Context) {
	result, err := h.svc.StorageTrashReceipt(c.Request.Context(), currentUserID(c), c.Param("id"))
	lifecycleResult(c, result, err)
}
