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

### 可选的版本署名

图片和视频插件均可在 `manifest.json` 顶层增加 `author`。例如一份来自示例工作室的声明可写成下面的片段。

```json
{
  "author": { "name": "示例工作室", "url": "https://example.org/studio/" }
}
```

- 未声明时省略整个字段。旧包显示「未署名」，`null`、空对象、未知键和重复键会使预检失败。
- `name` 必填，长度为 1–64 个 Unicode 码点。禁止首尾空白、控制字符、格式控制符、无效代理码点、行分隔符和段落分隔符。
- `url` 可省略。填写时使用小写 `https://` 开头的绝对主页，最多 2048 个可见 ASCII 字符。主机标签只允许字母、数字和内部连字符，每段 1–63 字符，总长最多 253 字符。可带 1–65535 端口、路径、查询和片段。不得含用户信息、空白、反斜杠、双引号、尖括号或错误百分号转义。原始地址按版本保存，宿主不预取链接。
- 安装前由宿主预检。仅凭站点版本号无法判断该实例是否支持署名。修改作者或主页时提升插件版本并重新构建，按新摘要重新审核。保留原包和原审核记录，切回旧版本时只读该版本的声明。
- 署名是作者自报信息。署名不授予权限，不证明身份或代码签名，不影响安全评级。商城发布方与作者分开记录。不能通过相同名称或主页推断二者属于同一账号，也不能从发布方补全旧包署名。

[本仓库的前后端校验样例](contracts/plugin-author.json)用于独立回归。仅增加版本署名，画布动作和权限协议保持不变。

### 自定义插件界面

开发者可以在安装包内自行构建完整的 HTML/CSS/JS 界面和图片处理逻辑。面板声明 `"layout": "custom"`，控件数组留空。例如：

```json
{ "id": "my-panel", "actionId": "edit", "layout": "custom", "controls": [] }
```

自定义面板的经典脚本通过 `definePluginUI(1, actions)` 注册。插件运行在独立 iframe，宿主提供容器 `root`、当前已授权的图片 `image`（Blob）、主题 `theme`、语言 `locale`、提交方法 `commit` 和退出方法 `close`。插件负责绘制界面、处理用户手势、编码结果，并调用异步提交方法。

```js
definePluginUI(1, {
  async edit({ root, image, theme, locale, commit, close }) {
    const button = document.createElement("button");
    button.textContent = "生成副本";
    root.append(button);
    button.onclick = async () => {
      const bitmap = await createImageBitmap(image);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      bitmap.close();
      const output = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      await commit({ type: "create-node", image: output, label: "副本" });
    };
  }
});
```

自定义界面使用与下表相同的节点权限。图片意图直接提交 `image: Blob`，支持 PNG、JPEG、WebP，最大 64 MiB，长边不超过 4096 像素。可选 `label`、`linkFromSource`（仅新建图片）。宿主解码文件检查尺寸、核对权限和当前节点，再创建或替换素材。也可通过 `{type: "update-node", label}` 修改当前标题。

安装预检只检查入口注册，并不交付素材。运行时使用不带同源权限的 iframe、CSP 和独立消息端口，插件不会获得宿主登录信息或任意素材查询接口。浏览器沙箱与 CSP 可限制常见的网络请求，但不能保证任意第三方脚本的所有外部通信路径均被封锁。实例超级管理员只应安装信任的代码包。

动作可返回 `null` 或下列意图。图片意图带 `crop: { x, y, width, height }`、`rotation`（0、90、180 或 270）、可选的 `flipX`、`flipY`。所有选框数值是原图宽高的比例。

| 意图 | 字段 | 所需权限 |
| --- | --- | --- |
| `preview` | 图片意图 | `canvas.image.read` |
| `create-node` | 图片意图，可选 `label` 和布尔值 `linkFromSource`，默认连接源图与结果 | `canvas.image.read`、`canvas.asset.create`、`canvas.node.create`、`canvas.history.commit` |
| `replace-node` | 图片意图，可选 `label` | `canvas.image.read`、`canvas.asset.create`、`canvas.node.replace`、`canvas.history.commit` |
| `update-node` | `label` | `canvas.image.read`、`canvas.node.update`、`canvas.history.commit` |

插件可在选择比例时返回 `preview`，按下保存时返回同样的图片参数和 `type: "create-node"`。宿主执行动作时显示「处理中」，接受新建意图后先添加结果节点和连线，再在结果节点里显示上传进度。导出和上传成功后，宿主将图片回填到该节点。失败时可在同一节点重试，删除结果会取消处理。节点和连线一起进入画布历史。需要独立结果时，插件可返回 `linkFromSource: false`。连线只能由宿主从当前源节点指向新建节点。

当前 SDK 的图片处理原语是裁切、旋转和翻转，宿主限制结果长边为 4096 像素。

## 视频节点协议

视频节点使用 SDK v2。插件贡献项的 nodeTypes 写成 ["video"]，权限申请 canvas.video.read、canvas.video.metadata、canvas.video.frame、canvas.video.thumbnails、canvas.video.trim。

视频插件可以使用宿主弹窗完成视频修剪和截帧，也可以使用 layout: "custom" 自己绘制播放器、时间线、字幕和调色界面。视频结果可以创建视频节点、创建图片节点或替换当前视频。宿主负责编码或上传进度、结果校验、连线、失败重试和画布撤销。

## 视频节点协议 v2

SDK v2 在同一套安装包协议上增加视频节点贡献点。视频插件的清单把 nodeTypes 写成 ["video"]，并申请视频权限。

视频入口示例

    {
      "surface": "canvas.nodeToolbar",
      "nodeTypes": ["video"],
      "actionId": "video.trim",
      "label": "视频修剪",
      "icon": "scissors",
      "panel": "video-trim"
    }

视频插件会在当前会话获得受控视频上下文，包含 nodeId、assetId、label、width、height、duration、frameRate、hasAudio 和 readOnly。

首阶段提供读取视频、读取元数据、生成时间轴缩略图、截取指定时间帧和视频修剪能力。插件可以返回视频结果，或者将指定视频帧作为图片结果写回画布。

    {
      "type": "create-node",
      "mediaType": "video",
      "video": outputBlob,
      "label": "修剪后视频",
      "linkFromSource": true
    }

    {
      "type": "create-node",
      "mediaType": "image",
      "image": frameBlob,
      "label": "视频帧 00:03.20",
      "linkFromSource": true
    }

自定义视频编辑使用 layout: "custom" 和 definePluginUI。插件自己绘制播放器、时间线、字幕、调色和参数界面。宿主负责隔离运行、视频授权、结果校验、上传、节点创建、连线、进度、重试和撤销。

已批准的包存于实例数据库。同一个插件的同一个版本号对应唯一内容。修改后提升版本号再打包。`hostRange` 支持由空格连接的一个到四个比较条件，例如 `>=0.8.5 <1.0.0`。未注入发行版本号的 `dev` 构建校验比较条件的语法和 SDK 版本。
