# Vibe Logisim — Brand Identity V1

[标志总览](guidelines/identity-preview.png) · [小尺寸对照](guidelines/small-size-test.png) · [桌面图标](guidelines/app-icon-preview.png) · [应用入口](../brand.ts)

## 1. 直接使用

| 场景 | 推荐文件 |
|---|---|
| README、网站页眉、文档（浅底） | `svg/lockup-horizontal-light.svg` |
| README、网站页眉、文档（深底） | `svg/lockup-horizontal-dark.svg` |
| 发布海报、启动页、封面 | `svg/lockup-stacked-light.svg` / `-dark.svg` |
| 软件内工具栏、头像、图标 | `svg/mark-light.svg` / `-dark.svg` |
| 紧贴图形边界的排版 | `svg/symbol-tight-light.svg` / `-dark.svg` |
| 16–24 px 图形 | `svg/mark-micro-light.svg` / `-dark.svg` |
| 浏览器 favicon | `icons/favicon.svg`（支持深浅主题媒体查询的浏览器中可自动适配） |
| Windows 桌面、启动器 | `icons/app-light.ico` 或 `icons/app-dark.ico` |
| 其他桌面系统 / 打包 | `icons/app-light-512.png`、`icons/app-light-1024.png` 等 |
| 单色印刷、单色界面 | `svg/*-mono-dark.svg` / `svg/*-mono-light.svg` |

`light` 表示用于浅色背景，`dark` 表示用于深色背景；`mono-dark` 表示深色墨色标识（适合浅底），`mono-light` 表示白色标识（适合深底）。所有 SVG、PNG 标识均为透明背景，带底板的 app-icon 则为可选的圆角方形应用图标。SVG 文件不依赖外部图像或字体；Wordmark 已转为字形轮廓。无需安装字体即可使用。

## 2. 几何与精修说明

- 以原稿图形宽高关系为基础，保持整体 V 外轮廓及原有圆形端点、折线切口、青色分块；未进行概念重设计。
- V 主轮廓斜边统一为距竖直方向 23°，左右镜像；四个顶部圆角使用相同半径，底部圆角使用另一组相同半径。转角使用真正的圆弧及相切连接。
- 电路走线横/竖向以及底部斜向分割缝使用统一的法向宽度（设计坐标 46 单位）；节点为正圆，走线外弯以圆弧处理。节点和走线为透明负空间。
- 标准方形画布中图形约占 80% 宽度，视觉中心适度下移；微型版本占约 90% 宽度，并将切缝从 46 增至 66、圆形节点半径从 64 增至 77 单位。微型版是独立光学尺寸，不能作为大尺寸主标识使用。
- 横排字标使用 Inter Display SemiBold 的字形轮廓，并做紧凑字距调整（约 -0.014 em）。正式名称采用 `Vibe Logisim`（首字母大写，保留空格）；仓库 slug 可继续使用 `vibe-logisim`。

## 3. 标准色

| Token | 浅色背景 | 深色背景 |
|---|---|---|
| Primary / Electric Blue | `#2C46E6` | `#7385FF` |
| Accent / Signal Cyan | `#00B5D9` | `#02D7FE` |
| Wordmark / Ink | `#171D2D` | `#F2F5FF` |
| 推荐背景示例 | `#FFFFFF` | `#161B27` |

原图主色中位数为 `#2C46E6` 和 `#02D7FE`。浅底版保留主蓝色、降低强调青色亮度：青色对白色背景的相对亮度对比度由约 1.73:1 提升至 2.44:1；深底版提升蓝色亮度，在推荐深底上约为 5.35:1。Logo 不适用普通正文的 WCAG 文字对比度要求；上述数值用于说明视觉适配差异，不表示可访问性认证。颜色令牌见 `guidelines/colors.json`。标识标准色不意味着 UI 正文、按钮或信号状态必须使用相同色值。

## 4. 使用规则（初版建议）

- 安全留白：对于紧边界图形 `symbol-tight-*`，四周至少留出图形可见宽度的 10%；标准方形图标已包含约 10% 的左右留白。组合标识在相邻内容密集时，也应额外预留同等级的空间。
- 图形单独使用：32 px 及以上使用标准版；16–24 px 使用微型版。低于 16 px 不建议使用。16 px 电路细节仍会有一定像素损失，主要依靠轮廓与色彩辨认。横排组合建议至少以约 180 px 总宽显示；不足时改用纯图形。
- 组合字标的图形、字距、相对大小和位置已经固定，不要在每个页面重新拼装。只允许等比缩放；不要拉伸、改变切口宽度、旋转、添加阴影、渐变、描边或任意替换色彩。
- 在复杂图像背景上先提供纯净底色或使用单色版本。浅底使用深色文字版，深底使用浅色文字版；不要把两者混用。
- App icon 的底板只是平台图标适配，不属于核心品牌图形；不用于取代 README 主标识。

## 5. 导出和验证

- `svg/`：完整可编辑 SVG 路径，标准 / 微型 / 紧边界、横排 / 竖排、深浅底 / 单色；以及应用图标。
- `png/`：透明图形的 16、24、32、48、64、128、256、512、1024 px 导出，16/24 px 使用微型结构；组合标识提供 1x / 2x。
- `icons/`：应用图标同尺寸 PNG；ICO 包含 16、24、32、48、64、128、256 px 独立位图；自适应 favicon SVG。
- `guidelines/identity-preview.png`：精修前后、完整组合、主题和色板。
- `guidelines/small-size-test.png`：在白色和深色背景上的真实像素及放大检查。
- `guidelines/app-icon-preview.png`：应用图标展示。
