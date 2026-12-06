package handler

import (
	"context"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

type storageOperationsAdmin interface {
	StorageOverview(context.Context) (*service.StorageOperationsOverview, error)
	PreviewSwitch(context.Context, uint64, uint64, bool, *int64) (*service.StorageSwitchPreview, error)
	ConfirmSwitch(context.Context, uint64, string) (*model.StorageSwitch, error)
	CheckBucket(context.Context, uint64) (storage.ProbeResult, error)
	RetireBucket(context.Context, uint64, uint64, int, string) error
	SetBucketAlerts(context.Context, model.StorageAlertSetting) error
	SetBucketBudget(ctx context.Context, actorID, id uint64, version int, rawBytes string) (*service.StorageBudget, error)
}

func (h *AdminStorageHandler) operations(c *gin.Context) (storageOperationsAdmin, bool) {
	ops, ok := h.svc.(storageOperationsAdmin)
	if !ok {
		response.Fail(c, errcode.ErrStorageUnavailable)
	}
	return ops, ok
}

func storageOpsReply(c *gin.Context, value any, err error) {
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, value)
}

// Overview 返回按桶汇总的运维数据。
func (h *AdminStorageHandler) Overview(c *gin.Context) {
	if ops, ok := h.operations(c); ok {
		value, err := ops.StorageOverview(c.Request.Context())
		storageOpsReply(c, value, err)
	}
}

// PreviewSwitch 检测目标并生成切换或回切预检。
func (h *AdminStorageHandler) PreviewSwitch(c *gin.Context) {
	var req struct {
		TargetID         uint64 `json:"target_id" binding:"required"`
		Rollback         bool   `json:"rollback"`
		ObservedRevision *int64 `json:"observed_revision"`
	}
	if !BindJSON(c, &req) {
		return
	}
	if ops, ok := h.operations(c); ok {
		value, err := ops.PreviewSwitch(c.Request.Context(), currentUserID(c), req.TargetID, req.Rollback, req.ObservedRevision)
		storageOpsReply(c, value, err)
	}
}

// ConfirmSwitch 提交当前管理员的预检。
func (h *AdminStorageHandler) ConfirmSwitch(c *gin.Context) {
	var req struct {
		Token string `json:"token" binding:"required,max=64"`
	}
	if !BindJSON(c, &req) {
		return
	}
	if ops, ok := h.operations(c); ok {
		value, err := ops.ConfirmSwitch(c.Request.Context(), currentUserID(c), req.Token)
		storageOpsReply(c, value, err)
	}
}

// CheckBucket 运行并保存分项健康检测。
func (h *AdminStorageHandler) CheckBucket(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	if ops, ok := h.operations(c); ok {
		value, err := ops.CheckBucket(c.Request.Context(), id)
		storageOpsReply(c, value, err)
	}
}

// RetireBucket 在依赖清零后退役存储配置。
func (h *AdminStorageHandler) RetireBucket(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	var req struct {
		Version  int    `json:"version" binding:"required,min=1"`
		Evidence string `json:"evidence" binding:"required,max=160"`
	}
	if !BindJSON(c, &req) {
		return
	}
	if ops, ok := h.operations(c); ok {
		storageOpsReply(c, nil, ops.RetireBucket(c.Request.Context(), currentUserID(c), id, req.Version, req.Evidence))
	}
}

// SetBucketAlerts 保存桶级容量与增长阈值。
func (h *AdminStorageHandler) SetBucketAlerts(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	var req model.StorageAlertSetting
	if !BindJSON(c, &req) {
		return
	}
	req.StorageID = id
	if ops, ok := h.operations(c); ok {
		storageOpsReply(c, nil, ops.SetBucketAlerts(c.Request.Context(), req))
	}
}

// SetBucketBudget 保存指定存储配置的容量预算。
func (h *AdminStorageHandler) SetBucketBudget(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	var req struct {
		Version     int    `json:"version" binding:"required,min=1"`
		BudgetBytes string `json:"budget_bytes" binding:"required,max=19"`
	}
	if !BindJSON(c, &req) {
		return
	}
	if ops, ok := h.operations(c); ok {
		value, err := ops.SetBucketBudget(c.Request.Context(), currentUserID(c), id, req.Version, req.BudgetBytes)
		storageOpsReply(c, value, err)
	}
}
