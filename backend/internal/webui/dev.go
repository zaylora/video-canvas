//go:build !webui

// Package webui 提供生产镜像内嵌的前端文件。
package webui

import "io/fs"

// Files 在普通 Go 构建中返回 nil，本地开发继续用 Vite。
func Files() fs.FS { return nil }
