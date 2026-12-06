package router

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
)

func registerStorageQuota(auth *gin.RouterGroup, quota *handler.StorageQuotaHandler, roles middleware.RoleLookup) {
	admin := auth.Group("/admin", middleware.RequireAdmin(roles))
	super := middleware.RequireSuperAdmin(roles)
	admin.GET("/storage-policies", quota.Policies)
	admin.GET("/storage-policies/history", quota.PolicyHistory)
	admin.PUT("/storage-policies/draft", super, quota.Draft)
	admin.POST("/storage-policies/preview", super, quota.Preview)
	admin.POST("/storage-policies/publish", super, quota.Publish)
	admin.POST("/storage-policies/:id/cancel", super, quota.Cancel)
	admin.GET("/storage-audit", super, quota.Audit)
	admin.GET("/users/:id/storage", quota.Account)
	admin.PUT("/users/:id/storage", quota.SetAccount)
	admin.GET("/users/:id/storage/assets", quota.AccountInventory)
	admin.GET("/users/:id/storage/materials", quota.AccountMaterials)
	admin.GET("/users/:id/storage/audit", quota.AccountAudit)
}
