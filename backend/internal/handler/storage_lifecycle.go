package handler

import (
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// StorageLifecycleHandler 提供个人和运维端的素材生命周期接口。
type StorageLifecycleHandler struct {
	svc *service.StorageLifecycleService
}

// CleanupItems 返回本人管理空间中的素材清单。
func (h *StorageLifecycleHandler) CleanupItems(c *gin.Context) {
	var filter model.StorageCleanupFilter
	if BindQuery(c, &filter) {
		items, err := h.svc.CleanupItems(c.Request.Context(), currentUserID(c), filter)
		lifecycleResult(c, items, err)
	}
}

// CleanupMedia 返回仅当前用户可读取的内联预览。
func (h *StorageLifecycleHandler) CleanupMedia(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	body, mediaType, size, err := h.svc.OpenCleanupMedia(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		lifecycleResult(c, nil, err)
		return
	}
	defer body.Close()
	c.DataFromReader(http.StatusOK, size, mediaType, io.LimitReader(body, size), map[string]string{
		"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'",
	})
}

// CleanupSummary 返回本人可清理范围的摘要。
func (h *StorageLifecycleHandler) CleanupSummary(c *gin.Context) {
	result, err := h.svc.CleanupSummary(c.Request.Context(), currentUserID(c))
	lifecycleResult(c, result, err)
}

// CleanupDeletionTasks 返回删除异常列表或指定任务。
func (h *StorageLifecycleHandler) CleanupDeletionTasks(c *gin.Context) {
	var filter model.CleanupDeletionFilter
	if BindQuery(c, &filter) {
		items, err := h.svc.CleanupDeletionTasks(c.Request.Context(), filter)
		lifecycleResult(c, items, err)
	}
}

// InspectCleanupDeletion 返回原任务、版本核验及审计记录。
func (h *StorageLifecycleHandler) InspectCleanupDeletion(c *gin.Context) {
	id, ok := pathID(c)
	if ok {
		result, err := h.svc.InspectCleanupDeletion(c.Request.Context(), id)
		lifecycleResult(c, result, err)
	}
}

// SetCleanupHold 提交管理员保护原因。
func (h *StorageLifecycleHandler) SetCleanupHold(c *gin.Context) {
	var uri struct {
		ID uint64 `uri:"id" binding:"required"`
	}
	var request struct {
		Reason string `json:"reason" binding:"required,max=200"`
	}
	if bindURI(c, &uri) && BindJSON(c, &request) {
		lifecycleResult(c, nil, h.svc.SetCleanupHold(c.Request.Context(), currentUserID(c), uri.ID, request.Reason, false))
	}
}

// RemoveCleanupHold 解除管理员施加的保护。
func (h *StorageLifecycleHandler) RemoveCleanupHold(c *gin.Context) {
	var uri struct {
		ID uint64 `uri:"id" binding:"required"`
	}
	if bindURI(c, &uri) {
		lifecycleResult(c, nil, h.svc.SetCleanupHold(c.Request.Context(), currentUserID(c), uri.ID, "", true))
	}
}

// CleanupProjects 列出本人仍可恢复的项目。
func (h *StorageLifecycleHandler) CleanupProjects(c *gin.Context) {
	var query struct {
		Offset int `form:"offset" binding:"min=0,max=100000"`
	}
	if BindQuery(c, &query) {
		result, err := h.svc.CleanupProjects(c.Request.Context(), currentUserID(c), query.Offset)
		lifecycleResult(c, result, err)
	}
}

// CleanupProject 预览删除项目影响的素材。
func (h *StorageLifecycleHandler) CleanupProject(c *gin.Context) {
	h.cleanupProjectRequest(c, false)
}

// RestoreCleanupProject 恢复本人的画布或短剧。
func (h *StorageLifecycleHandler) RestoreCleanupProject(c *gin.Context) {
	h.cleanupProjectRequest(c, true)
}

func (h *StorageLifecycleHandler) cleanupProjectRequest(c *gin.Context, restore bool) {
	var uri struct {
		Kind string `uri:"kind" binding:"required,oneof=canvas drama"`
		ID   string `uri:"id" binding:"required"`
	}
	if !bindURI(c, &uri) {
		return
	}
	id, valid := idcodec.Decode(uri.ID)
	if !valid {
		response.Fail(c, errcode.ErrInvalidParams)
		return
	}
	owner := currentUserID(c)
	if restore {
		lifecycleResult(c, nil, h.svc.RestoreCleanupProject(c.Request.Context(), owner, id, uri.Kind))
		return
	}
	project, err := h.svc.CleanupProject(c.Request.Context(), owner, id, uri.Kind)
	lifecycleResult(c, project, err)
}

// PrepareCleanup 冻结本次清理的素材清单。
func (h *StorageLifecycleHandler) PrepareCleanup(c *gin.Context) {
	var req struct {
		Action string   `json:"action" binding:"required,oneof=trash purge"`
		IDs    []string `json:"ids" binding:"required,min=1,max=100"`
	}
	if !BindJSON(c, &req) {
		return
	}
	ids := make([]uint64, 0, len(req.IDs))
	for _, raw := range req.IDs {
		id, err := strconv.ParseUint(raw, 10, 63)
		if err != nil || id == 0 {
			response.Fail(c, errcode.ErrInvalidParams)
			return
		}
		ids = append(ids, id)
	}
	result, err := h.svc.PrepareCleanup(c.Request.Context(), currentUserID(c), req.Action, ids)
	lifecycleResult(c, result, err)
}

// ConfirmCleanup 校验预览并提交清理动作。
func (h *StorageLifecycleHandler) ConfirmCleanup(c *gin.Context) {
	var uri struct {
		ID string `uri:"id" binding:"required,max=80"`
	}
	if bindURI(c, &uri) {
		applied, err := h.svc.ConfirmCleanup(c.Request.Context(), currentUserID(c), uri.ID)
		lifecycleResult(c, gin.H{"applied": applied}, err)
	}
}

// NewStorageLifecycleHandler 组装素材生命周期接口。
func NewStorageLifecycleHandler(svc *service.StorageLifecycleService) *StorageLifecycleHandler {
	return &StorageLifecycleHandler{svc: svc}
}

// Policy 返回当前生命周期规则。
func (h *StorageLifecycleHandler) Policy(c *gin.Context) {
	policy, err := h.svc.Policy(c.Request.Context())
	lifecycleResult(c, policy, err)
}

// SetPolicy 更新试点规则。
func (h *StorageLifecycleHandler) SetPolicy(c *gin.Context) {
	var policy model.StorageLifecyclePolicy
	if BindJSON(c, &policy) {
		lifecycleResult(c, nil, h.svc.SetPolicy(c.Request.Context(), currentUserID(c), policy))
	}
}

// Preview 分页查看只读预演结果。
func (h *StorageLifecycleHandler) Preview(c *gin.Context) {
	var query struct {
		Before uint64 `form:"before"`
		Owner  uint64 `form:"user_id"`
		Bucket uint64 `form:"storage_id"`
		Reason string `form:"reason" binding:"max=40"`
		Limit  int    `form:"limit" binding:"omitempty,min=1,max=100"`
	}
	if BindQuery(c, &query) {
		items, err := h.svc.Preview(c.Request.Context(), query.Before, query.Owner, query.Bucket, query.Reason, query.Limit)
		lifecycleResult(c, items, err)
	}
}

// Personal 返回本人账号的生命周期记录。
func (h *StorageLifecycleHandler) Personal(c *gin.Context) { h.items(c, currentUserID(c)) }

// AdminItems 返回运维端的生命周期记录。
func (h *StorageLifecycleHandler) AdminItems(c *gin.Context) { h.items(c, 0) }

func (h *StorageLifecycleHandler) items(c *gin.Context, owner uint64) {
	var query struct {
		Before uint64  `form:"before"`
		State  string  `form:"state" binding:"omitempty,oneof=notified kept restored trashed deleting failed deleted"`
		Limit  int     `form:"limit" binding:"omitempty,min=1,max=100"`
		UserID *uint64 `form:"user_id" binding:"omitempty,gt=0"`
	}
	if BindQuery(c, &query) {
		if owner != 0 {
			query.State = ""
		} else if query.UserID != nil {
			owner = *query.UserID
		}
		items, err := h.svc.Items(c.Request.Context(), owner, query.Before, query.State, query.Limit)
		lifecycleResult(c, items, err)
	}
}

// Events 返回某项素材的运维审计记录。
func (h *StorageLifecycleHandler) Events(c *gin.Context) {
	var uri struct {
		ID uint64 `uri:"id"`
	}
	if bindURI(c, &uri) {
		items, err := h.svc.Events(c.Request.Context(), uri.ID)
		lifecycleResult(c, items, err)
	}
}

// AdminStats reports the backlog across all owners.
func (h *StorageLifecycleHandler) AdminStats(c *gin.Context) {
	var query struct {
		UserID *uint64 `form:"user_id" binding:"omitempty,gt=0"`
	}
	if BindQuery(c, &query) {
		var owner uint64
		if query.UserID != nil {
			owner = *query.UserID
		}
		h.stats(c, owner)
	}
}

// PersonalStats reports only the signed-in user's backlog.
func (h *StorageLifecycleHandler) PersonalStats(c *gin.Context) { h.stats(c, currentUserID(c)) }

func (h *StorageLifecycleHandler) stats(c *gin.Context, owner uint64) {
	result, err := h.svc.Stats(c.Request.Context(), owner)
	lifecycleResult(c, result, err)
}

// PrepareBatch saves a reviewable batch without editing asset state.
func (h *StorageLifecycleHandler) PrepareBatch(c *gin.Context) {
	var req struct {
		Kind string   `json:"kind" binding:"required,oneof=existing delete retry"`
		IDs  []string `json:"ids" binding:"required,min=1,max=100"`
	}
	if !BindJSON(c, &req) {
		return
	}
	ids := make([]uint64, 0, len(req.IDs))
	for _, raw := range req.IDs {
		id, err := strconv.ParseUint(raw, 10, 63)
		if err != nil || id == 0 {
			response.Fail(c, errcode.ErrInvalidParams)
			return
		}
		ids = append(ids, id)
	}
	batch, err := h.svc.PrepareBatch(c.Request.Context(), currentUserID(c), req.Kind, ids)
	lifecycleResult(c, batch, err)
}

// ConfirmBatch confirms the exact snapshot owned by this operator.
func (h *StorageLifecycleHandler) ConfirmBatch(c *gin.Context) {
	var uri struct {
		ID string `uri:"id" binding:"required,max=40"`
	}
	if bindURI(c, &uri) {
		applied, err := h.svc.ConfirmBatch(c.Request.Context(), currentUserID(c), uri.ID)
		lifecycleResult(c, gin.H{"applied": applied}, err)
	}
}

// UserAction 接收用户保留和恢复操作。
func (h *StorageLifecycleHandler) UserAction(c *gin.Context) {
	var uri struct {
		ID uint64 `uri:"id" binding:"required"`
	}
	var req struct {
		Action string `json:"action" binding:"required"`
	}
	if !bindURI(c, &uri) || !BindJSON(c, &req) {
		return
	}
	lifecycleResult(c, nil, h.svc.UserAction(c.Request.Context(), currentUserID(c), uri.ID, req.Action))
}

func lifecycleResult(c *gin.Context, data any, err error) {
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, data)
}
