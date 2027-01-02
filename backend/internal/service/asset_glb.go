package service

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	// assetMimeGLB 是首版唯一支持的 3D 模型格式（自包含 glTF 2.0 二进制容器）。
	assetMimeGLB = "model/gltf-binary"
	// assetKindModel3D 是模型素材的 kind 取值，和 image / video / audio 并列。
	assetKindModel3D = "model3d"
	// maxModel3DBytes 是单个 3D 模型文件的大小上限（50MB），低于通用素材上限。
	maxModel3DBytes int64 = 50 << 20
	// msgInvalidGLB 是 GLB 结构、版本或外部依赖校验失败时给用户的文案。
	msgInvalidGLB = "GLB 模型文件无效：仅支持自包含的 glTF 2.0 二进制文件，不接受外部依赖"

	glbHeaderSize      = 12
	glbChunkHeaderSize = 8
	glbChunkJSON       = 0x4E4F534A // "JSON"
	glbChunkBIN        = 0x004E4942 // "BIN\x00"
	glbMaxChunks       = 16
)

// validateGLB 校验 GLB 容器结构、glTF 2.0 JSON 与自包含约束：
// 魔数 / 版本 / 声明长度与实际大小一致、块对齐且不越界、首个块是唯一 JSON 块、
// 至多一个 BIN 块并与 buffer 对应，任何层级都不允许出现外部 uri。
// 任何一项不满足都返回错误，调用方据此拒绝入库。
func validateGLB(ra io.ReaderAt, size int64) error {
	if size < glbHeaderSize || size > maxModel3DBytes {
		return errors.New("GLB 文件大小无效")
	}
	var header [glbHeaderSize]byte
	if _, err := ra.ReadAt(header[:], 0); err != nil {
		return fmt.Errorf("读取 GLB 头失败: %w", err)
	}
	if err := validateGLBHeader(header[:], size); err != nil {
		return err
	}
	jsonChunk, hasBIN, binLen, err := readGLBChunks(ra, size)
	if err != nil {
		return err
	}
	return validateGLBJSON(jsonChunk, hasBIN, binLen)
}

// validateGLBHeader 校验 GLB 头：魔数 glTF、版本 2 与声明长度等于实际大小。
func validateGLBHeader(header []byte, size int64) error {
	if string(header[:4]) != "glTF" || binary.LittleEndian.Uint32(header[4:8]) != 2 {
		return errors.New("GLB 魔数或版本不正确")
	}
	if int64(binary.LittleEndian.Uint32(header[8:12])) != size {
		return errors.New("GLB 声明长度与实际大小不一致")
	}
	return nil
}

// glbChunk 解析出的单个 GLB 块；JSON 块额外带内容，BIN 块只关心长度。
type glbChunk struct {
	typ    uint32
	length uint32
	next   int64
	data   []byte
}

// readGLBChunk 读取并校验 offset 处的块头与边界，JSON 块顺带读出内容。
func readGLBChunk(ra io.ReaderAt, offset, size int64) (glbChunk, error) {
	if offset+glbChunkHeaderSize > size {
		return glbChunk{}, errors.New("GLB 块结构不完整")
	}
	var hdr [glbChunkHeaderSize]byte
	if _, err := ra.ReadAt(hdr[:], offset); err != nil {
		return glbChunk{}, fmt.Errorf("读取 GLB 块头失败: %w", err)
	}
	length := binary.LittleEndian.Uint32(hdr[0:4])
	typ := binary.LittleEndian.Uint32(hdr[4:8])
	if length%4 != 0 {
		return glbChunk{}, errors.New("GLB 块长度未按 4 字节对齐")
	}
	start := offset + glbChunkHeaderSize
	end := start + int64(length)
	if end > size {
		return glbChunk{}, errors.New("GLB 块越界")
	}
	chunk := glbChunk{typ: typ, length: length, next: end}
	if typ == glbChunkJSON {
		data := make([]byte, length)
		if _, err := ra.ReadAt(data, start); err != nil {
			return glbChunk{}, fmt.Errorf("读取 GLB JSON 块失败: %w", err)
		}
		chunk.data = data
	}
	return chunk, nil
}

// readGLBChunks 遍历 GLB 块：首个块是唯一 JSON 块，至多一个 BIN 块，且刚好铺满文件。
func readGLBChunks(ra io.ReaderAt, size int64) ([]byte, bool, uint32, error) {
	offset := int64(glbHeaderSize)
	chunks := 0
	hasJSON, hasBIN := false, false
	var jsonChunk []byte
	var binLen uint32
	for offset < size {
		chunks++
		if chunks > glbMaxChunks {
			return nil, false, 0, errors.New("GLB 块结构不完整")
		}
		chunk, err := readGLBChunk(ra, offset, size)
		if err != nil {
			return nil, false, 0, err
		}
		switch chunk.typ {
		case glbChunkJSON:
			if hasJSON || chunks != 1 || chunk.length == 0 {
				return nil, false, 0, errors.New("GLB JSON 块位置或数量无效")
			}
			jsonChunk, hasJSON = chunk.data, true
		case glbChunkBIN:
			if !hasJSON || hasBIN || chunks != 2 {
				return nil, false, 0, errors.New("GLB BIN 块位置或数量无效")
			}
			hasBIN, binLen = true, chunk.length
		}
		offset = chunk.next
	}
	if !hasJSON || offset != size {
		return nil, false, 0, errors.New("GLB 缺少 JSON 内容")
	}
	return jsonChunk, hasBIN, binLen, nil
}

func validateGLBJSON(raw []byte, hasBIN bool, binLen uint32) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var root any
	if err := dec.Decode(&root); err != nil {
		return errors.New("GLB JSON 内容损坏")
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("GLB JSON 块末尾有多余内容")
	}
	doc, ok := root.(map[string]any)
	if !ok {
		return errors.New("GLB JSON 顶层必须是对象")
	}
	if err := rejectGLBURIs(doc); err != nil {
		return err
	}
	asset, _ := doc["asset"].(map[string]any)
	version, _ := asset["version"].(string)
	if asset == nil || version != "2.0" {
		return errors.New("GLB 缺少 glTF 2.0 版本声明")
	}
	rawBuffers, hasBuffers := doc["buffers"]
	if !hasBuffers {
		if hasBIN {
			return errors.New("GLB 含多余 BIN 块")
		}
		return nil
	}
	buffers, ok := rawBuffers.([]any)
	if !ok || len(buffers) > 1 {
		return errors.New("GLB 仅支持单一内嵌 buffer")
	}
	if len(buffers) == 0 {
		if hasBIN {
			return errors.New("GLB 含多余 BIN 块")
		}
		return nil
	}
	if !hasBIN {
		return errors.New("GLB 缺少内嵌 BIN 块")
	}
	buffer, ok := buffers[0].(map[string]any)
	if !ok {
		return errors.New("GLB buffer 定义无效")
	}
	byteLength, ok := glbInteger(buffer["byteLength"])
	if !ok || byteLength <= 0 || byteLength > int64(binLen) || int64(binLen)-byteLength > 3 {
		return errors.New("GLB buffer 长度与 BIN 块不一致")
	}
	return nil
}

// rejectGLBURIs 递归拒绝 JSON 任意层级里的 uri 字段：自包含 GLB 的全部资源都必须在 BIN 块内。
func rejectGLBURIs(value any) error {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			if key == "uri" {
				return errors.New("GLB 不接受外部资源 URI")
			}
			if err := rejectGLBURIs(child); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range typed {
			if err := rejectGLBURIs(child); err != nil {
				return err
			}
		}
	}
	return nil
}

func glbInteger(value any) (int64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	v, err := number.Int64()
	return v, err == nil
}
