# 分镜叙事 · 图片模板

- 25宫格连贯分镜（`storyboard_25_grid`）
- 剧情推演四宫格（`story_pitch_four_grid`）
- 画面推演-3秒后（`image_projection_after_3s`）
- 画面推演-5秒前（`image_projection_before_5s`）

资源包 `1.0.1` 补充包作者署名 [quchenchen](https://github.com/quchenchen/)。署名仅供展示，不代表身份认证或授权。模板内容、原始来源和许可保持不变。作者字段和模板注册按 SDK v0.1.0 核对。包作者与模板来源分别记录，资源声明不作为可执行插件安装。

直接读取 [manifest.json](manifest.json) 中的 `templates` 数组，按 `id` 取用 `prompt`。本包仅含只读资源，可离线使用，无需宿主或 SDK。此目录未打包为可安装的 ZIP。

在本目录执行 `node --test story.test.mjs` 验证内容。

来源为连镜 [TEMPLATE_PRESETS](https://github.com/zaylora/video-canvas/blob/812bc82a26a06fb639db9a8981f948a80edb479a/web/src/constants/presets.ts#L720)，沿用仓库根目录的 MIT 许可。
