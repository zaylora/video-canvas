# 画布插件 SDK v1

实例超级管理员在「管理后台 → 系统设置 → 画布插件」上传独立 ZIP，核对插件 ID、版本、宿主范围、摘要和权限，再点「安装并启用」。升级使用同样的上传流程。旧版可从列表切回，停用或卸载后，用户先前保存的结果仍是普通图片节点。

启用后，在普通个人画布选中一张编辑状态下的已保存图片。插件动作以清单里的名称显示在节点工具栏的加工区，排在内置工具之后。点击动作即可打开插件。关闭动作会丢弃草稿。提交成功后，画布的撤销命令可以回退这次节点编辑。

## 独立工程

ZIP 根目录包含三项，打包时直接传文件路径，避免额外目录条目。

```sh
zip -q image-tools-1.0.0.zip manifest.json dist/main.js ui/panel.json
```

- `manifest.json` 声明 `schemaVersion: 1`、`sdkVersion: 1`、`pluginId`、`title`、`version`、`hostRange`、`entry: "dist/main.js"`、`ui: "ui/panel.json"`、`permissions` 和一个 `contributions` 条目。贡献项包含 `surface: "canvas.nodeToolbar"`、`nodeTypes: ["image"]`、`actionId`、`label` 和 `panel`。
- `ui/panel.json` 的 `id` 与 `actionId` 对应清单，`selection: true` 开启宿主选框。在 `controls` 声明 `button` 或 `select`，各有独立的 `event` 和 `label`。声明 `primary: true` 的按钮排在工具栏右侧或弹窗底部。选择器声明 `options` 和其中的一个 `default`。
- 面板可选 `"layout": "dialog"` 打开图片编辑弹窗。左侧显示原图和可选的裁切选框，右侧显示插件声明的控件和撤销操作，主按钮位于右侧底部。窄屏使用上下布局。省略布局或声明 `"layout": "toolbar"` 时继续使用节点旁的胶囊工具栏。两种布局共用动作协议、图片预览、权限和结果提交。
- `dist/main.js` 是一个 UTF-8 经典脚本，可以由独立 TypeScript 工程构建。入口通过 `definePlugin(1, actions)` 注册，以清单中的 `actionId` 作为函数名。控件事件携带 `event`、可选 `value`、归一化 `crop`、`rotation`、可选翻转值和原图 `image.width/height`。

清单里的贡献项和面板控件都可以设置 `icon`。宿主支持 `crop`、`puzzle`、`scissors`、`proportions`、`rotate-cw`、`rotate-ccw`、`flip-horizontal`、`flip-vertical`、`lightbulb`。例如裁切入口声明 `"icon": "crop"`，旋转按钮声明 `"icon": "rotate-cw"`。省略时入口显示拼图图标，面板控件保留文字。图标由宿主渲染，声明了图标的 ZIP 需要支持该字段的宿主版本。

### 灯光调节

灯光插件在 `layout: "dialog"` 的面板中声明 `lighting`，并省略 `selection` 或设为 false。其字段为 `presets`（1 至 18 组带名称的预设）和 `colors`（1 至 24 个六位十六进制颜色）。预设中每盏灯都有 `x`、`y`、`intensity`、`softness` （均为 0 至 1）以及 `color`。每组支持 1 至 4 盏灯。

```json
{
  "presets": [
    {
      "label": "柔光",
      "lights": [{ "x": 0.3, "y": 0.2, "intensity": 0.8, "softness": 0.7, "color": "#FFFFFF" }]
    }
  ],
  "colors": ["#FFFFFF", "#FFB45A", "#80ACFF"]
}
```

宿主初始使用第一个预设，用户可选择预设、增删灯光、拖动位置、修改强度、柔度或颜色。保存事件会携带当前 `lighting` 灯光数组，插件可将它随图片意图返回。宿主用同一个二维图像补光算法生成预览和输出，处理不调用模型。

动作可返回 `null` 或下列意图。图片意图带 `crop: { x, y, width, height }`、`rotation`（0、90、180 或 270）、可选的 `flipX`、`flipY`。所有选框数值是原图宽高的比例。

| 意图 | 字段 | 所需权限 |
| --- | --- | --- |
| `preview` | 图片意图 | `canvas.image.read` |
| `create-node` | 图片意图，可选 `label` 和布尔值 `linkFromSource`，默认连接源图与结果 | `canvas.image.read`、`canvas.asset.create`、`canvas.node.create`、`canvas.history.commit` |
| `replace-node` | 图片意图，可选 `label` | `canvas.image.read`、`canvas.asset.create`、`canvas.node.replace`、`canvas.history.commit` |
| `update-node` | `label` | `canvas.image.read`、`canvas.node.update`、`canvas.history.commit` |

插件可在选择比例时返回 `preview`，按下保存时返回同样的图片参数和 `type: "create-node"`。宿主执行动作时显示「处理中」，接受新建意图后先添加结果节点和连线，再在结果节点里显示上传进度。导出和上传成功后，宿主将图片回填到该节点。失败时可在同一节点重试，删除结果会取消处理。节点和连线一起进入画布历史。需要独立结果时，插件可返回 `linkFromSource: false`。连线只能由宿主从当前源节点指向新建节点。

当前 SDK 的图片处理原语是裁切、旋转、翻转和可选的二维灯光补正，宿主限制结果长边为 4096 像素。

已批准的包存于实例数据库。同一个插件的同一个版本号对应唯一内容。修改后提升版本号再打包。`hostRange` 支持由空格连接的一个到四个比较条件，例如 `>=0.8.5 <1.0.0`。未注入发行版本号的 `dev` 构建校验比较条件的语法和 SDK 版本。
