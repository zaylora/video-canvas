package handler

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// StorageQuotaHandler 处理个人中心和后台的存储配额请求。
type StorageQuotaHandler struct{ svc *service.StorageQuotaService }

// NewStorageQuotaHandler 组装存储配额接口。
func NewStorageQuotaHandler(svc *service.StorageQuotaService) *StorageQuotaHandler {
	return &StorageQuotaHandler{svc: svc}
}

func respondStorageQuota(c *gin.Context, result any, err error) {
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, result)
}

// Me 返回当前登录账号的存储额度和用量。
func (h *StorageQuotaHandler) Me(c *gin.Context) {
	result, err := h.svc.Snapshot(c.Request.Context(), currentUserID(c))
	respondStorageQuota(c, result, err)
}

// PersonalInventory returns the signed-in account's matching inventory page.
func (h *StorageQuotaHandler) PersonalInventory(c *gin.Context) {
	var filter model.StorageInventoryFilter
	if BindQuery(c, &filter) {
		items, err := h.svc.PersonalInventory(c.Request.Context(), currentUserID(c), filter)
		respondStorageQuota(c, items, err)
	}
}

// AccountInventory returns redacted large-file metadata for the requested account.
func (h *StorageQuotaHandler) AccountInventory(c *gin.Context) {
	if id, ok := pathID(c); ok {
		items, err := h.svc.AccountInventory(c.Request.Context(), actorID(c), id)
		respondStorageQuota(c, items, err)
	}
}

// AccountMaterials 返回管理员可见的账号素材占用清单。
func (h *StorageQuotaHandler) AccountMaterials(c *gin.Context) {
	id, ok := pathID(c)
	var filter model.AccountStorageMaterialFilter
	if ok && BindQuery(c, &filter) {
		page, err := h.svc.AccountMaterials(c.Request.Context(), actorID(c), id, filter)
		respondStorageQuota(c, page, err)
	}
}

// Policies 查询活动、草稿、待生效和近期历史策略。
func (h *StorageQuotaHandler) Policies(c *gin.Context) {
	result, err := h.svc.Policies(c.Request.Context())
	respondStorageQuota(c, result, err)
}

// PolicyHistory 按版本游标查询策略历史。
func (h *StorageQuotaHandler) PolicyHistory(c *gin.Context) {
	var query struct {
		BeforeID uint64 `form:"before_id"`
	}
	if BindQuery(c, &query) {
		rows, err := h.svc.PolicyHistory(c.Request.Context(), query.BeforeID)
		respondStorageQuota(c, rows, err)
	}
}

// Draft 保存策略草稿。
func (h *StorageQuotaHandler) Draft(c *gin.Context) {
	var request model.StorageQuotaDraftRequest
	if !BindJSON(c, &request) {
		return
	}
	result, err := h.svc.SaveDraft(c.Request.Context(), actorID(c), request)
	respondStorageQuota(c, result, err)
}

// Preview 预估策略变动并生成限时确认凭证。
func (h *StorageQuotaHandler) Preview(c *gin.Context) {
	var request model.StorageQuotaPreviewRequest
	if !BindJSON(c, &request) {
		return
	}
	result, err := h.svc.Preview(c.Request.Context(), actorID(c), request)
	respondStorageQuota(c, result, err)
}

// Publish 核对预览凭证并发布草稿。
func (h *StorageQuotaHandler) Publish(c *gin.Context) {
	var request model.StorageQuotaPublishRequest
	if !BindJSON(c, &request) {
		return
	}
	result, err := h.svc.Publish(c.Request.Context(), actorID(c), request)
	respondStorageQuota(c, result, err)
}

// Cancel 取消一项尚未生效的策略。
func (h *StorageQuotaHandler) Cancel(c *gin.Context) {
	var request struct {
		Reason string `json:"reason" binding:"required"`
	}
	id, ok := pathID(c)
	if !ok || !BindJSON(c, &request) {
		return
	}
	err := h.svc.Cancel(c.Request.Context(), actorID(c), id, request.Reason)
	respondStorageQuota(c, nil, err)
}

// Account 查询指定账号的配额配置和当前用量。
func (h *StorageQuotaHandler) Account(c *gin.Context) {
	if id, ok := pathID(c); ok {
		result, err := h.svc.Account(c.Request.Context(), actorID(c), id)
		respondStorageQuota(c, result, err)
	}
}

// SetAccount 保存指定账号的套餐、覆盖和临时扩容。
func (h *StorageQuotaHandler) SetAccount(c *gin.Context) {
	var request model.StorageQuotaAccountRequest
	id, ok := pathID(c)
	if !ok || !BindJSON(c, &request) {
		return
	}
	request.UserID = id
	result, err := h.svc.SetAccount(c.Request.Context(), actorID(c), request)
	respondStorageQuota(c, result, err)
}

// Audit 查询逆序分页的配额操作记录。
func (h *StorageQuotaHandler) Audit(c *gin.Context) {
	h.audit(c, nil)
}

// AccountAudit 查询指定账号的配额操作记录。
func (h *StorageQuotaHandler) AccountAudit(c *gin.Context) {
	if id, ok := pathID(c); ok {
		h.audit(c, &id)
	}
}

func (h *StorageQuotaHandler) audit(c *gin.Context, userID *uint64) {
	var query struct {
		BeforeID uint64 `form:"before_id"`
		Action   string `form:"action" binding:"omitempty,oneof=draft publish cancel entitlement delegation"`
	}
	if !BindQuery(c, &query) {
		return
	}
	result, err := h.svc.Audit(c.Request.Context(), actorID(c), userID, query.BeforeID, query.Action)
	respondStorageQuota(c, result, err)
}
