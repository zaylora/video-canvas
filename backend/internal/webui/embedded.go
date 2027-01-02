//go:build webui

// Package webui 提供生产镜像内嵌的前端文件。
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var bundle embed.FS

// Files 只开放 Vite 构建产物，不能访问配置、日志或用户素材。
func Files() fs.FS {
	files, err := fs.Sub(bundle, "dist")
	if err != nil {
		panic(err) // 路径是编译时常量，错误只能来自构建配置
	}
	return files
}
