package service_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"strings"
	"testing"
	"time"

	. "video-canvas/internal/service"

	"video-canvas/internal/config"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/storage"
)

// testGLB 构造一个 GLB 容器：header + JSON chunk + 可选 BIN chunk。
// jsonText 直接作为 JSON 内容；bin 为空时不写 BIN chunk。
func testGLB(t testing.TB, jsonText string, bin []byte) []byte {
	t.Helper()
	jsonBytes := []byte(jsonText)
	for len(jsonBytes)%4 != 0 {
		jsonBytes = append(jsonBytes, ' ')
	}
	chunks := make([]byte, 0)
	chunks = append(chunks, glbChunkBytes(0x4E4F534A, jsonBytes)...)
	if bin != nil {
		padded := append([]byte{}, bin...)
		for len(padded)%4 != 0 {
			padded = append(padded, 0)
		}
		chunks = append(chunks, glbChunkBytes(0x004E4942, padded)...)
	}
	total := 12 + len(chunks)
	out := make([]byte, 0, total)
	out = append(out, 'g', 'l', 'T', 'F')
	out = binary.LittleEndian.AppendUint32(out, 2)
	out = binary.LittleEndian.AppendUint32(out, uint32(total))
	return append(out, chunks...)
}

func glbChunkBytes(typ uint32, payload []byte) []byte {
	out := binary.LittleEndian.AppendUint32(nil, uint32(len(payload)))
	out = binary.LittleEndian.AppendUint32(out, typ)
	return append(out, payload...)
}

func validTestGLB(t testing.TB) []byte {
	bin := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	js := `{"asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[]}],"buffers":[{"byteLength":8}]}`
	return testGLB(t, js, bin)
}

func TestAssetModel3D_ProbeAndWhitelist(t *testing.T) {
	glb := validTestGLB(t)
	if got := AssetMimeExt["model/gltf-binary"]; got != ".glb" {
		t.Errorf("model/gltf-binary 扩展名 = %q，期望 .glb", got)
	}
	if got := AssetKindOfMime("model/gltf-binary"); got != "model3d" {
		t.Errorf("assetKindOfMime = %q，期望 model3d", got)
	}
	mime, ok := SniffAssetMime(glb[:min(len(glb), 32)])
	if !ok || mime != "model/gltf-binary" {
		t.Errorf("嗅探 GLB = %q ok=%v", mime, ok)
	}
	// 版本不是 2 的 GLB 不应被当作合法模型类型
	bad := append([]byte{}, glb...)
	binary.LittleEndian.PutUint32(bad[4:8], 1)
	if mime, ok := SniffAssetMime(bad[:32]); ok {
		t.Errorf("GLB v1 不应嗅探成功：%q", mime)
	}
	if mime, ok := SniffAssetMime(validTestGLB(t)[:12]); !ok || mime != "model/gltf-binary" {
		t.Errorf("12 字节 GLB 头应足以嗅探：%q ok=%v", mime, ok)
	}
}

func TestAssetService_UploadModel3D(t *testing.T) {
	ctx := context.Background()

	t.Run("合法自包含 GLB 存为 model3d", func(t *testing.T) {
		svc, repo, store := newAssetTestService(config.Storage{MaxUpload: 10 << 20})
		glb := validTestGLB(t)
		v, err := svc.Upload(ctx, 7, UploadInput{FileName: "椅子.glb", Size: int64(len(glb)), Body: bytes.NewReader(glb)})
		if err != nil {
			t.Fatal(err)
		}
		if v.Kind != "model3d" || v.MimeType != "model/gltf-binary" || v.ByteSize != int64(len(glb)) || v.URL == "" {
			t.Errorf("视图不对：%+v", v)
		}
		row := repo.rows[v.ID]
		if row == nil || row.Kind != "model3d" || row.MimeType != "model/gltf-binary" || row.Width != 0 || row.Height != 0 || row.DurationMs != 0 {
			t.Errorf("素材行不对：%+v", row)
		}
		if !strings.HasSuffix(row.StorageKey, ".glb") {
			t.Errorf("对象 key 应以 .glb 结尾：%q", row.StorageKey)
		}
		if row.FileName != "椅子.glb" || row.Sha256 == "" {
			t.Errorf("文件名或哈希不对：%+v", row)
		}
		if len(store.objects) != 1 {
			t.Errorf("应写入一个对象，实际 %d", len(store.objects))
		}
	})

	invalid := []struct {
		name string
		body func(t testing.TB) []byte
	}{
		{"截断头部", func(t testing.TB) []byte { return append([]byte("glTF"), 1, 0, 0, 0) }},
		{"声明长度不符", func(t testing.TB) []byte {
			glb := validTestGLB(t)
			binary.LittleEndian.PutUint32(glb[8:12], uint32(len(glb)+4))
			return glb
		}},
		{"JSON 块缺失", func(t testing.TB) []byte {
			payload := []byte{1, 2, 3, 4}
			total := 12 + 8 + len(payload)
			out := append([]byte("glTF"), make([]byte, 8)...)
			binary.LittleEndian.PutUint32(out[4:8], 2)
			binary.LittleEndian.PutUint32(out[8:12], uint32(total))
			return append(out, glbChunkBytes(0x004E4942, payload)...)
		}},
		{"JSON 文本损坏", func(t testing.TB) []byte { return testGLB(t, `{"asset":`, nil) }},
		{"不支持的 glTF 版本", func(t testing.TB) []byte { return testGLB(t, `{"asset":{"version":"2.invalid"}}`, nil) }},
		{"缺少 asset 版本", func(t testing.TB) []byte { return testGLB(t, `{"buffers":[{"byteLength":8}]}`, make([]byte, 8)) }},
		{"外部 buffer URI", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"buffers":[{"byteLength":8,"uri":"chair.bin"}]}`, nil)
		}},
		{"数据 URI buffer", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"buffers":[{"byteLength":8,"uri":"data:application/octet-stream;base64,AA=="}]}`, nil)
		}},
		{"外部图片 URI", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"images":[{"uri":"texture.png"}],"buffers":[{"byteLength":8}]}`, make([]byte, 8))
		}},
		{"嵌套扩展里的 URI", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"extensions":{"EXT_x":{"uri":"https://example.com/a.png"}},"buffers":[{"byteLength":8}]}`, make([]byte, 8))
		}},
		{"有 buffer 但缺 BIN 块", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"buffers":[{"byteLength":8}]}`, nil)
		}},
		{"有 BIN 块但无 buffer", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"}}`, make([]byte, 8))
		}},
		{"BIN 块短于 byteLength", func(t testing.TB) []byte {
			return testGLB(t, `{"asset":{"version":"2.0"},"buffers":[{"byteLength":16}]}`, make([]byte, 8))
		}},
		{"第二个 JSON 块", func(t testing.TB) []byte {
			js := []byte(`{"asset":{"version":"2.0"}}`)
			for len(js)%4 != 0 {
				js = append(js, ' ')
			}
			chunks := append(glbChunkBytes(0x4E4F534A, js), glbChunkBytes(0x4E4F534A, js)...)
			total := 12 + len(chunks)
			out := []byte("glTF")
			out = binary.LittleEndian.AppendUint32(out, 2)
			out = binary.LittleEndian.AppendUint32(out, uint32(total))
			return append(out, chunks...)
		}},
		{"块长度未按 4 字节对齐", func(t testing.TB) []byte {
			js := []byte(`{"asset":{"version":"2.0"}}`)
			chunks := glbChunkBytes(0x4E4F534A, js) // 长度 25 非 4 倍数
			total := 12 + len(chunks)
			out := []byte("glTF")
			out = binary.LittleEndian.AppendUint32(out, 2)
			out = binary.LittleEndian.AppendUint32(out, uint32(total))
			return append(out, chunks...)
		}},
	}
	for _, tc := range invalid {
		t.Run("拒绝非法 GLB："+tc.name, func(t *testing.T) {
			svc, _, store := newAssetTestService(config.Storage{MaxUpload: 10 << 20})
			before := assetSpoolFiles(t)
			body := tc.body(t)
			if body == nil {
				t.Fatal("测试数据构造失败")
			}
			_, err := svc.Upload(ctx, 7, UploadInput{FileName: "bad.glb", Size: int64(len(body)), Body: bytes.NewReader(body)})
			if err == nil || assetErrCode(t, err) != errcode.ErrAssetInvalid.Code {
				t.Fatalf("期望参数错误，实际：%v", err)
			}
			if len(store.objects) != 0 {
				t.Errorf("非法文件不应写入存储：%d", len(store.objects))
			}
			if after := assetSpoolFiles(t); after != before {
				t.Errorf("临时文件未清理：before=%d after=%d", before, after)
			}
		})
	}

	t.Run("超过模型 50MB 上限按 413 拒绝", func(t *testing.T) {
		svc, _, store := newAssetTestService(config.Storage{MaxUpload: 64 << 20})
		size := (50 << 20) + 1
		body := make([]byte, size)
		copy(body, "glTF")
		binary.LittleEndian.PutUint32(body[4:8], 2)
		binary.LittleEndian.PutUint32(body[8:12], uint32(size))
		_, err := svc.Upload(ctx, 7, UploadInput{FileName: "huge.glb", Size: int64(size), Body: bytes.NewReader(body)})
		if err == nil || assetErrCode(t, err) != errcode.ErrAssetTooLarge.Code {
			t.Fatalf("期望 413，实际：%v", err)
		}
		if len(store.objects) != 0 {
			t.Error("超限文件不应写入存储")
		}
	})

	t.Run("改名成 .glb 的文本/图片仍按内容识别或拒绝", func(t *testing.T) {
		svc, _, _ := newAssetTestService(config.Storage{MaxUpload: 10 << 20})
		// 伪装成 glb 的 PNG 仍按图片类型入库（类型以内容为准），不能变成 model3d
		png := assetTestPNG(t, 4, 4)
		v, err := svc.Upload(ctx, 7, UploadInput{FileName: "fake.glb", Body: bytes.NewReader(png)})
		if err != nil {
			t.Fatal(err)
		}
		if v.Kind != "image" || v.MimeType != "image/png" {
			t.Errorf("PNG 内容应按图片入库：%+v", v)
		}
		// 只有 glTF 魔数但内容损坏的伪模型必须拒绝
		fake := []byte("glTF\x02\x00\x00\x00\x20\x00\x00\x00not-a-real-glb-file-content")
		if _, err := svc.Upload(ctx, 7, UploadInput{FileName: "fake2.glb", Body: bytes.NewReader(fake)}); assetErrCode(t, err) != errcode.ErrAssetInvalid.Code {
			t.Errorf("伪 GLB 魔数应被拒绝：%v", err)
		}
	})
}

func TestAssetService_DirectUploadModel3D(t *testing.T) {
	ctx := context.Background()

	t.Run("申请直传：记录 model3d 意图与 .glb 扩展名", func(t *testing.T) {
		e := newDirectEnv(t, storage.DirectPostPolicy)
		in := UploadIntentInput{FileName: "桌子.glb", Size: 2048, MimeType: "model/gltf-binary"}
		v, err := e.svc.CreateUploadIntent(ctx, 7, in)
		if err != nil {
			t.Fatal(err)
		}
		intent := e.intent.rows[v.IntentID]
		if intent == nil || intent.Kind != "model3d" || intent.MimeType != "model/gltf-binary" || !strings.HasSuffix(intent.StorageKey, ".glb") {
			t.Fatalf("意图不对：%+v", intent)
		}
		if e.store.req.ContentType != "model/gltf-binary" {
			t.Errorf("签发请求 Content-Type = %q", e.store.req.ContentType)
		}
	})

	t.Run("直传签发沿用更小的模型限制", func(t *testing.T) {
		e := newDirectEnv(t, storage.DirectPostPolicy)
		svc := NewAssetService(e.repo, e.reg, config.Storage{MaxUpload: 200 << 20})
		svc.SetUploadIntents(e.intent)
		_, err := svc.CreateUploadIntent(ctx, 7, UploadIntentInput{FileName: "limit.glb", Size: 50 << 20, MimeType: "model/gltf-binary"})
		if err != nil {
			t.Fatal(err)
		}
		if e.store.req.MaxSize != 50<<20 {
			t.Fatalf("直传策略上限 %d，期望 50 MiB", e.store.req.MaxSize)
		}
	})
	t.Run("申请直传超过 50MB 拒绝且不记录意图", func(t *testing.T) {
		repo := newFakeAssetRepo()
		store := newFakeDirectStore(storage.DirectPostPolicy)
		h := objectHandle(2, store, time.Hour)
		h.DirectUpload = true
		reg := newFakeRegistry(2, h)
		intent := newFakeIntentRepo()
		svc := NewAssetService(repo, reg, config.Storage{MaxUpload: 200 << 20})
		svc.SetUploadIntents(intent)
		_, err := svc.CreateUploadIntent(ctx, 7, UploadIntentInput{FileName: "huge.glb", Size: (50 << 20) + 1, MimeType: "model/gltf-binary"})
		if err == nil || assetErrCode(t, err) != errcode.ErrAssetTooLarge.Code {
			t.Fatalf("期望 413，实际：%v", err)
		}
		if len(intent.rows) != 0 || store.signs != 0 {
			t.Errorf("超限时不应记录意图或签发凭证：rows=%d signs=%d", len(intent.rows), store.signs)
		}
	})

	t.Run("完成直传：校验 GLB 内容后登记为 model3d", func(t *testing.T) {
		e := newDirectEnv(t, storage.DirectPostPolicy)
		glb := validTestGLB(t)
		v, err := e.svc.CreateUploadIntent(ctx, 7, UploadIntentInput{FileName: "椅子.glb", Size: int64(len(glb)), MimeType: "model/gltf-binary"})
		if err != nil {
			t.Fatal(err)
		}
		key := e.intent.rows[v.IntentID].StorageKey
		e.store.objects[key], e.store.types[key] = glb, "model/gltf-binary"
		view, err := e.svc.CompleteUpload(ctx, 7, v.IntentID)
		if err != nil {
			t.Fatal(err)
		}
		row := e.repo.rows[view.ID]
		if row == nil || row.Kind != "model3d" || row.MimeType != "model/gltf-binary" || row.ByteSize != int64(len(glb)) || !strings.HasSuffix(row.StorageKey, ".glb") {
			t.Fatalf("入库行不对：%+v", row)
		}
		if e.intent.rows[v.IntentID].CompletedAt == nil {
			t.Error("意图应标记完成")
		}
		if view.Kind != "model3d" || view.MimeType != "model/gltf-binary" || view.URL != "/files/"+row.StorageKey {
			t.Errorf("视图不对：%+v", view)
		}
	})

	t.Run("完成直传：外部依赖/损坏 GLB 被拒绝并清理对象与意图", func(t *testing.T) {
		cases := map[string][]byte{
			"外部 buffer URI": testGLB(t, `{"asset":{"version":"2.0"},"buffers":[{"byteLength":8,"uri":"https://example.com/chair.bin"}]}`, nil),
			"损坏 JSON":       testGLB(t, `{not json`, nil),
			"截断容器":          append(validTestGLB(t)[:20], 0),
		}
		for name, content := range cases {
			t.Run(name, func(t *testing.T) {
				e := newDirectEnv(t, storage.DirectPostPolicy)
				v, err := e.svc.CreateUploadIntent(ctx, 7, UploadIntentInput{FileName: "bad.glb", Size: int64(len(content)), MimeType: "model/gltf-binary"})
				if err != nil {
					t.Fatal(err)
				}
				key := e.intent.rows[v.IntentID].StorageKey
				e.store.objects[key], e.store.types[key] = content, "model/gltf-binary"
				_, err = e.svc.CompleteUpload(ctx, 7, v.IntentID)
				if err == nil || assetErrCode(t, err) != errcode.ErrAssetInvalid.Code {
					t.Fatalf("期望参数错误，实际：%v", err)
				}
				if len(e.store.objects) != 0 || len(e.intent.rows) != 0 || len(e.repo.rows) != 0 {
					t.Errorf("应清理对象、意图与素材：obj=%d intent=%d asset=%d", len(e.store.objects), len(e.intent.rows), len(e.repo.rows))
				}
			})
		}
	})

	t.Run("完成直传：伪造 MIME 双向拒绝", func(t *testing.T) {
		png := assetTestPNG(t, 8, 8)
		glb := validTestGLB(t)
		cases := []struct {
			name     string
			declared string
			file     string
			content  []byte
		}{
			{"声明 glb 实为 png", "model/gltf-binary", "fake.glb", png},
			{"声明 png 实为 glb", "image/png", "fake.png", glb},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				e := newDirectEnv(t, storage.DirectPostPolicy)
				v, err := e.svc.CreateUploadIntent(ctx, 7, UploadIntentInput{FileName: tc.file, Size: int64(len(tc.content)), MimeType: tc.declared})
				if err != nil {
					t.Fatal(err)
				}
				key := e.intent.rows[v.IntentID].StorageKey
				e.store.objects[key], e.store.types[key] = tc.content, tc.declared
				_, err = e.svc.CompleteUpload(ctx, 7, v.IntentID)
				if err == nil || assetErrCode(t, err) != errcode.ErrAssetInvalid.Code {
					t.Fatalf("期望参数错误，实际：%v", err)
				}
				if len(e.store.objects) != 0 || len(e.intent.rows) != 0 || len(e.repo.rows) != 0 {
					t.Errorf("应清理对象、意图与素材：obj=%d intent=%d asset=%d", len(e.store.objects), len(e.intent.rows), len(e.repo.rows))
				}
			})
		}
	})
}
