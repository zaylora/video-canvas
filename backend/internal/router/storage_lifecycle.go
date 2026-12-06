package router

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
)

func registerStorageLifecycle(me, auth *gin.RouterGroup, lifecycle *handler.StorageLifecycleHandler, roles middleware.RoleLookup) {
	me.GET("/storage-lifecycle", lifecycle.Personal)
	me.GET("/storage-lifecycle/stats", lifecycle.PersonalStats)
	me.POST("/storage-lifecycle/:id", lifecycle.UserAction)
	me.GET("/storage-cleanup/items", lifecycle.CleanupItems)
	me.GET("/storage-cleanup/trash", lifecycle.StorageTrash)
	me.POST("/storage-cleanup/trash/previews", lifecycle.PrepareTrashPurge)
	me.GET("/storage-cleanup/trash/previews/:id", lifecycle.StorageTrashReceipt)
	me.GET("/storage-cleanup/media/:id", lifecycle.CleanupMedia)
	me.GET("/storage-cleanup/summary", lifecycle.CleanupSummary)
	me.GET("/storage-cleanup/projects", lifecycle.CleanupProjects)
	me.GET("/storage-cleanup/projects/:kind/:id", lifecycle.CleanupProject)
	me.POST("/storage-cleanup/projects/:kind/:id/restore", lifecycle.RestoreCleanupProject)
	me.POST("/storage-cleanup/previews", lifecycle.PrepareCleanup)
	me.POST("/storage-cleanup/previews/:id/confirm", lifecycle.ConfirmCleanup)
	admin := auth.Group("/admin/storage-lifecycle", middleware.RequireAdmin(roles))
	super := middleware.RequireSuperAdmin(roles)
	admin.GET("/policy", lifecycle.Policy)
	admin.PUT("/policy", super, lifecycle.SetPolicy)
	admin.GET("/preview", lifecycle.Preview)
	admin.GET("/items", lifecycle.AdminItems)
	admin.GET("/stats", lifecycle.AdminStats)
	admin.POST("/batches", super, lifecycle.PrepareBatch)
	admin.POST("/batches/:id/confirm", super, lifecycle.ConfirmBatch)
	admin.GET("/items/:id/audit", super, lifecycle.Events)
	admin.PUT("/items/:id/hold", super, lifecycle.SetCleanupHold)
	admin.DELETE("/items/:id/hold", super, lifecycle.RemoveCleanupHold)
	admin.GET("/reconciliation", lifecycle.ReconciliationFindings)
	admin.GET("/reconciliation/deletion-tasks", lifecycle.CleanupDeletionTasks)
	admin.GET("/reconciliation/deletion-tasks/:id", lifecycle.InspectCleanupDeletion)
	admin.POST("/reconciliation/scan", super, lifecycle.ReconcileStorage)
	admin.POST("/reconciliation/:id/review", super, lifecycle.ReviewReconciliation)
}
