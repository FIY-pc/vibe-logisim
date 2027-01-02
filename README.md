<div align="center">

# Vibe Logisim

**现代化的 Logisim 工作台：高速仿真、资料阅读与 AI 协作一体化。**

标准元件电路与原版 Logisim（Logisim-ITA 2.16）直接互通。

[English](README.en.md) · [下载最新版](https://github.com/FIY-pc/vibe-logisim/releases/latest) · [性能基准](benchmarks/README.md) · [更新说明](docs/releases/v27.1.3.md)

<p>
  <a href="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/ai-workflow-demo.gif"><img src="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/ai-workflow-demo.gif" width="49%" alt="AI 读任务书 PDF 搭建 16 位 CPU 并接出 40×25 彩色字符显存屏延时演示" /></a>
  <a href="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/fast-sim-demo.gif"><img src="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/fast-sim-demo.gif" width="49%" alt="16 位自研 CPU 实跑 ~16,350 tick/s 驱动 32×32 RGB332 显存像素屏演示" /></a>
</p>

</div>

## 你能用它做什么

- **高速仿真引擎**：基于 [Slew](https://github.com/Zebraine/Slew) 自动加速，无缝兼容原版电路，让复杂 CPU 与大型电路流畅运行。
- **现代 Logisim 工作台**：支持主电路与子电路并排对照、波形追踪，以及拖入 CSV / Excel 真值表一键生成组合逻辑。
- **可交互硬件作品**：内置总线型**显存像素屏**、**字符显存屏**，以及自定义面板、键盘绑定按钮与鼠标输入，支持一键导出为原版 Logisim-ITA 2.16 可直接运行的作品包。
- **看得懂电路的 AI 助手**：选中电路或直接引用工程里的 PDF、图片与其他文件，即可让 AI 搭电路、讲原理或按实时信号查错；改动可对比并一键撤销，支持 ChatGPT、自定义 API 与本机 Codex。

## 仿真性能

内置高速引擎与原版 Logisim-ITA 2.16.2.2 的纯仿真耗时中位数对比（[复现方法](benchmarks/README.md)）：

| 场景 | 平台 | 原版引擎 | 内置高速引擎 | 对比 |
| --- | --- | ---: | ---: | --- |
| 16 位单周期 CPU（197,893 拍，纯仿真） | Windows x64 | 30.06 s | **2.48 s** | **12.1×** |
| 64 行直接映射 Cache（412,575 拍，纯仿真） | Windows x64 | 40.78 s | **2.93 s** | **13.9×** |
| 16 位单周期 CPU（197,893 拍，纯仿真） | Linux x64 | 22.28 s | **1.48 s** | **15.1×** |
| 64 行直接映射 Cache（412,575 拍，纯仿真） | Linux x64 | 30.44 s | **2.02 s** | **15.1×** |

## 下载安装

前往 [Releases](https://github.com/FIY-pc/vibe-logisim/releases/latest) 下载对应系统的版本，无需另装 Java 等运行环境。

| 平台 | 推荐下载 | 启动方式 |
| --- | --- | --- |
| **Windows 10/11 (x64)** | `…-win32-x64-setup.exe`（安装版）<br>`…-win32-x64.zip`（便携版） | 安装后从开始菜单打开（离线安装需已有 WebView2）；便携版解压后运行 `start.cmd` |
| **Linux (x64)** | `…-linux-x64.deb` / `…-linux-x64.tar.xz` | 安装 `.deb`，或解压后运行 `./start.sh`（需 GTK 3、WebKitGTK 4.1） |
| **macOS 13.5+ (Apple Silicon)** | `…-darwin-arm64.dmg` / `.zip` | 将 `Vibe Logisim.app` 拖入「应用程序」（预览版，未公证） |
| **macOS 13.5+ (Intel)** | `…-darwin-x64.dmg` / `.zip` | 将 `Vibe Logisim.app` 拖入「应用程序」（预览版，未公证） |

> macOS 目前为预览包，使用开发签名且尚未完成 Apple 公证，首次打开时可能需要在系统安全设置中允许运行。

**无 GUI Python SDK & CLI**（约 5 MB，无需桌面端、Java 或 Node.js，适合自动评测、脚本搭图与外部 AI 助手）：

```sh
pip install vibelogisim
```

也可从 [Releases](https://github.com/FIY-pc/vibe-logisim/releases/latest) 下载离线 `.whl`，详见 [Python SDK 使用说明](sdk/python/README.md)。

## 快速上手

1. **打开或新建电路**：打开单个 `.circ` 文件（手动保存），或打开整个工程文件夹（可同时浏览其中的文档与组件库）。
2. **开始画图与仿真**：
   - 把左侧「电路」列表中的子电路拖到画布右边缘，即可**并排查看**主图与子电路的实时信号。
   - 在「电路 → 生成组合逻辑… → 真值表」中，可直接粘贴或拖入 CSV / Excel，预览验证后再应用到画布。
3. <a id="在画布旁对话"></a>**接入 AI 助手（可选）**：点击右上角「助手」，按你的习惯任选一种方式：
   - **自定义 API / ChatGPT 登录**：打开「助手设置」，选择自定义接口或 ChatGPT 登录。
   - **本机 Codex**：已登录的 Codex（桌面版或 CLI）会自动出现，可直接新建或在侧栏接续已有对话；如需在外部 Codex 桌面端通过 `@Vibe Logisim`（或 CLI 中 `$vibe-logisim`）查看选区和编辑电路，在「助手设置 → Codex」中开启电路访问即可（详见 [Codex 集成指南](plugins/codex/README.md)）。

## 参与开发

技术栈：Rust、Tauri 2、React 19、TypeScript。

准备好 Node.js 24（24.15.0+）、rustup、JDK 17+ 和 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/) 后运行：

```sh
npm ci
npm run setup
npm run desktop
```

进一步了解：[开发说明](docs/development.md) · [系统架构](docs/architecture.md) · [打包与分发](docs/distribution.md) · [Python SDK & CLI](sdk/python/README.md)

## 致谢

- [Slew](https://github.com/Zebraine/Slew)（原 `logisim-rs`，本工程集成其 MIT 许可的 `1d9f3dc` 版本）：提供内置高速仿真引擎与组合逻辑综合的核心底座（`logisim-core`、`logisim-sim`）。
- [Logisim-ITA](https://github.com/Logisim-Ita/Logisim)（GPL-3.0）：提供原版电路格式、兼容仿真与元件库生态。

## 许可

[GPL-3.0](LICENSE)。安装包内第三方组件的许可声明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
