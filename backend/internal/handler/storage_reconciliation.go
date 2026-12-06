package handler

import (
	"strconv"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
)

// ReconciliationFindings 查询云存储对账异常。
func (h *StorageLifecycleHandler) ReconciliationFindings(c *gin.Context) {
	var filter model.StorageReconciliationFilter
	if BindQuery(c, &filter) {
		findings, err := h.svc.ReconciliationFindings(c.Request.Context(), filter)
		lifecycleResult(c, findings, err)
	}
}

// ReconcileStorage 扫描指定存储的一页对象或素材。
func (h *StorageLifecycleHandler) ReconcileStorage(c *gin.Context) {
	var request model.StorageReconciliationScan
	if BindJSON(c, &request) {
		result, err := h.svc.ReconcileStorage(c.Request.Context(), currentUserID(c), request)
		lifecycleResult(c, result, err)
	}
}

// ReviewReconciliation 为本次异常记录复查结论。
func (h *StorageLifecycleHandler) ReviewReconciliation(c *gin.Context) {
	var uri struct {
		ID uint64 `uri:"id" binding:"required"`
	}
	var request struct {
		ScanID string `json:"scan_id" binding:"required"`
		Note   string `json:"note" binding:"required,max=300"`
	}
	if !bindURI(c, &uri) || !BindJSON(c, &request) {
		return
	}
	scan, err := strconv.ParseUint(request.ScanID, 10, 63)
	if err != nil || scan == 0 {
		response.Fail(c, errcode.ErrInvalidParams)
		return
	}
	lifecycleResult(c, nil, h.svc.ReviewReconciliation(c.Request.Context(), currentUserID(c), uri.ID, scan, request.Note))
}
