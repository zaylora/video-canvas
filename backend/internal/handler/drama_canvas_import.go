package handler

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// DramaCanvasImportHandler 提供短剧转画布的预览、创建和结果查询。
type DramaCanvasImportHandler struct {
	service *service.DramaCanvasImportService
}

// NewDramaCanvasImportHandler 创建短剧转画布接口。
func NewDramaCanvasImportHandler(service *service.DramaCanvasImportService) *DramaCanvasImportHandler {
	return &DramaCanvasImportHandler{service: service}
}

// Preview 确认账号拥有源短剧并计算导入报告。
func (handler *DramaCanvasImportHandler) Preview(c *gin.Context) {
	id, ok := CanvasPathID(c)
	var request model.DramaCanvasImportScope
	if !ok || !BindJSON(c, &request) {
		return
	}
	preview, err := handler.service.Preview(c.Request.Context(), currentUserID(c), id, request)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, preview)
}

// Create 受理通过预览确认的导入。
func (handler *DramaCanvasImportHandler) Create(c *gin.Context) {
	id, ok := CanvasPathID(c)
	var request model.CreateDramaCanvasImportReq
	if !ok || !BindJSON(c, &request) {
		return
	}
	job, err := handler.service.Create(c.Request.Context(), currentUserID(c), id, request)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, job)
}

// List 获取原短剧的可见导入历史。
func (handler *DramaCanvasImportHandler) List(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	jobs, err := handler.service.List(c.Request.Context(), currentUserID(c), id, 0)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, jobs)
}

// Status 查询当前项目的一次已受理导入。
func (handler *DramaCanvasImportHandler) Status(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	jobID, ok := idcodec.Decode(c.Param("jobId"))
	if !ok || jobID == 0 {
		response.Fail(c, errcode.ErrInvalidParams.WithMsg("导入任务 ID 格式错误"))
		return
	}
	jobs, err := handler.service.List(c.Request.Context(), currentUserID(c), id, jobID)
	if err != nil {
		response.Fail(c, err)
		return
	}
	if len(jobs) == 0 {
		response.Fail(c, errcode.ErrDramaNotFound)
		return
	}
	response.OK(c, jobs[0])
}
