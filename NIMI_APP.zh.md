# 漫画工坊 · Manga Editor Desu!

面向 Nimi 桌面端与 Hosted Web 适配的 Manga Editor Desu! 漫画创作工坊。内置 69 套分镜模板、自由裁切分镜刀、48 种对话气泡、横排/竖排漫画文字、网点纸、画笔与印刷级 DPI 导出，并融合 Nimi AI 剧本对白助手、可选分镜插画生成与 Nimi PC 项目存档。

## 快速上手

1. 打开应用即可直接进入交互式 Fabric.js 漫画画布——无需先登录即可完整使用分镜模板、气泡、竖排文字、网点、画笔、多页管理与本地 `.lz4` / PNG / SVG 导出。
2. 在左侧工具栏挑选竖版或横版分镜模板，将图片拖入分镜框，添加气泡对白或直接手绘网点与线条。
3. 点击顶部导航栏的 **Nimi AI Studio** 按钮打开可折叠侧栏：
   - **剧本与对白（`writer`）：** 流式生成分镜脚本、精炼气泡台词、拟声词（SFX）及中日英漫画对白翻译，支持随时取消与一键**插入气泡文字**到当前画布。
   - **分镜插画（`artist`，可选）：** 通过提示词生成漫画分镜插画，支持实时进度/取消、预览、下载 PNG，以及一键**插入选中分镜框 / 画布**。
4. 通过 **文件 -> Nimi PC 项目存档**（或侧栏的**项目存档**页签），可将完整多页 `.lz4` 漫画项目保存到 Nimi PC，并在不同会话间恢复。

## 模型配置

所有 AI 模型路由与凭据均由你 Nimi PC 上的 Nimi Center 统一托管，Nimi AI 功能不会索取或保存任何第三方 API Key：

- **AI 漫画剧本与对白（`writer`，AI 文本必选）：** 驱动流式分镜脚本、气泡对白润色、拟声词建议与中日英对白翻译。
- **AI 分镜插画（`artist`，可选）：** 按需调用 `image.generate` 生成漫画分镜插画；未配置时不影响纯排版、手绘与剧本对白功能。

## 数据处理与存储

- **访客预览模式（未连接 Nimi）：** 画布编辑、本地 `.lz4` / PNG / SVG 导出、偏好设置与浏览器自动保存（`localforage` IndexedDB）仅保留在当前浏览器本地，不会上传到 Nimi PC。
- **Nimi PC 漫画项目存档（连接后）：** 点击保存到 Nimi PC 会将包含嵌入图片、图层、气泡与历史的完整多页 `.lz4` 压缩归档写入 Nimi PC Runtime 托管资源存储（`storage.assets`），并通过 SHA-256 校验与原子清单（`manga-editor-desu/v1/projects-index.json`）管理，不受 256 KiB JSON 文档上限限制。
- **访客草稿隔离：** 浏览器本地自动保存绝不会静默合并到已登录账号的 Nimi PC 项目库中；连接后若检测到本地自动保存草稿，你可以显式选择将其导入 Nimi PC 存档或保留在本地。
- **退出登录、撤权或切换账号：** 立即中止所有在途 AI 文本流与生图任务，释放预览图片内存并清空已认证的 Nimi PC 项目列表缓存。

## 已知限制

- **前台会话执行：** 画布渲染、导出与 AI 生成均在当前窗口中运行；关闭或刷新页面将取消进行中的 AI 任务。
- **桌面端与网页端分区独立：** Desktop（`managed-web`）与 Hosted Web（`web`）在 Nimi Runtime 中拥有独立存储分区；跨端迁移项目可使用标准 `.lz4` 项目文件导出与导入。
- **断线状态透明：** 与 Nimi PC 断开连接时，Nimi PC 存档操作会清晰提示未连接，绝不会误报已保存；本地 `.lz4` / PNG / SVG 下载始终可用。

## 帮助与源码

- Nimi 适配仓库：https://github.com/nimiplatform/manga-editor-desu
- 问题反馈与支持：https://github.com/nimiplatform/manga-editor-desu/issues
- 上游项目（GPL-3.0）：https://github.com/new-sankaku/manga-editor-desu
