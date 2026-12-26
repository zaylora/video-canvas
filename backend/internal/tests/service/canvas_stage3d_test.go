package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	. "video-canvas/internal/service"
)

func stageGraph(fields string) json.RawMessage {
	return json.RawMessage(`{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台",` + fields + `}}],"edges":[]}`)
}

func TestCanvasUpdateStageProtection(t *testing.T) {
	const stage = `"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"props":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}]}`
	const backup = `"scene":{"version":1,"note":"original"}`
	const future = `"stage3d":{"version":999,"keep":true}`
	for _, c := range []struct {
		name, before, after string
		allow               bool
	}{
		{"原样保存", stage, stage, true}, {"副本被删除", stage + "," + backup, stage, false},
		{"添加副本", stage, stage + "," + backup, false}, {"被旧场景覆盖", stage, backup, false},
		{"保留未来版本", future, future, true}, {"禁止重置未来版本", future, stage, false},
		{"禁止更换损坏值", `"stage3d":null`, stage, false}, {"禁止损坏舞台重写", `"stage3d":{"version":2}`, stage, false},
		{"禁止改为损坏舞台", stage, `"stage3d":{"version":2}`, false},
		{"旧场景升级保留原文", backup, stage + "," + backup, true}, {"升级丢弃原文", backup, stage, false},
		{"旧场景照常编辑", backup, `"scene":{"version":1}`, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := newOpsCanvasRepo(3, nil)
			repo.cv.PayloadJSON = datatypes.JSON(stageGraph(c.before))
			saved, err := NewCanvasProjectService(repo).Update(context.Background(), 9, 5, &model.UpdateCanvasProjectReq{Revision: 3, PayloadJSON: stageGraph(c.after)})
			if c.allow {
				if err != nil || repo.updates != 1 || saved.Revision != 4 {
					t.Fatalf("正常保存失败 %v", err)
				}
				return
			}
			var biz *errcode.Error
			if !errors.As(err, &biz) || biz.Code != errcode.ErrCanvasConflict.Code || repo.updates != 0 {
				t.Fatalf("应在写入前保护，更新 %d 次，错误 %v", repo.updates, err)
			}
		})
	}
}

func TestCanvasStageExportReportsIncompatibleScene(t *testing.T) {
	e := newTransferEnv(t, string(stageGraph(`"stage3d":{"version":99}`)))
	_, err := e.svc.Export(context.Background(), transferUser, 5)
	var biz *errcode.Error
	if !errors.As(err, &biz) || biz.Code != errcode.ErrCanvasPayload.Code {
		t.Fatalf("不支持的存档应返回可理解的业务错误 %v", err)
	}
}
