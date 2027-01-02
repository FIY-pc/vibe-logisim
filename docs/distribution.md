# 分发构建

Windows x64 提供当前用户 NSIS 安装程序与便携 ZIP。Linux x64 提供 Debian 安装包与便携 tar.xz。macOS Apple Silicon / Intel 提供 DMG 和包含 `.app` 的 ZIP。默认包包含 Node.js、裁剪 Java、Logisim-ITA、已编译桥接和内置 AI 运行时。人工编辑和仿真不需要模型服务。

## 构建与产物

准备 [开发环境](development.md)，在目标平台执行：

```sh
npm ci
npm run package:desktop
npm run test:product
npm run test:desktop
```

打包原版兼容资源时，构建机还需 Python 3.8 或更高版本（Windows 的 `python` 或其他系统的 `python3`），仅使用标准库整理源码归档。使用桌面应用无需安装 Python。

构建脚本下载并校验锁定输入，使用 `jlink` 裁剪 Java，编译桥接，打包 TypeScript 运行时并构建 Tauri。构建只复制明确的产品资源，不包含账户、会话、个人工程或开发机配置。`config/runtime-lock.json` 固定 Java 和 Logisim；`scripts/workbench/runtime-lock.json` 固定 Node.js。

| 平台    | `.workbench-cache/release/` 中的产物      | 启动                       |
| ------- | ----------------------------------------- | -------------------------- |
| Windows | `vibe-logisim-<版本>-win32-x64-setup.exe` | 安装后从开始菜单打开       |
| Windows | `vibe-logisim-<版本>-win32-x64.zip`       | 解压后运行 `start.cmd`     |
| Linux   | `vibe-logisim-<版本>-linux-x64.deb`       | 通过系统包管理器安装后打开 |
| Linux   | `vibe-logisim-<版本>-linux-x64.tar.xz`    | 解压后运行 `./start.sh`    |
| macOS Apple Silicon | `vibe-logisim-<版本>-darwin-arm64.dmg` / `.zip` | 拖入“应用程序”后打开 `.app` |
| macOS Intel | `vibe-logisim-<版本>-darwin-x64.dmg` / `.zip` | 拖入“应用程序”后打开 `.app` |

每个平台另生成 `SHA256SUMS-<平台>.txt`。Tauri 原始安装包保存在 `target/release/bundle/`；本地桌面检查使用 `.workbench-cache/Vibe-Logisim-<平台>` 及同名归档。

Windows 安装程序使用 NSIS 固实 LZMA 压缩，字典为 32 MiB，便携包保持 ZIP。机房离线安装或使用 Windows 便携包时，系统需已安装 Microsoft Edge WebView2。联网安装时，安装程序仍可补装缺少的 WebView2。Windows 10 1903 及以后支持包内 Java 使用的 UTF-8 进程代码页。

Linux CI 在 Ubuntu 24.04 上构建，目标系统需要 GTK 3、WebKitGTK 4.1 和兼容 glibc。Linux AI 命令隔离需要 systemd 用户会话。

Linux 构建便携包使用 GNU tar 与 xz（Ubuntu 的 `xz-utils`）。Debian 包由 Tauri 直接压缩为 `control.tar.xz` 和 `data.tar.xz`。CI 在启动应用前校验两份产物的 SHA-256、实际压缩格式以及便携归档与发布副本的一致性。

从对应版本的发布页下载 Linux 包和 `SHA256SUMS`，核对文件名与摘要。系统依赖已装好时可离线用包管理器安装或升级 `.deb`。便携版请先关闭旧程序，再用 `tar -xf 归档文件名` 解压到新目录，从 `Vibe-Logisim-linux-x64/` 运行 `./start.sh`。这个命令也适用于旧版 `.tar.gz` 和单独分发的 Linux 兼容包。兼容包的解压位置见下文。

macOS 目标为 13.5 及以上（与内置 Node.js 24 的最低系统版本一致），使用系统 WKWebView，按架构分别构建，不能只交叉编译外壳后混用另一架构的 Node/Java。Temurin 的 `Contents/Home` 被裁剪为独立运行时；包内 Mach-O（Node、Java、原生扩展）先签名，Tauri 再签名整个 `.app`。默认使用 ad-hoc 本地签名，适用于开发预览，不等于 Developer ID 签名或 Apple 公证。从网络下载的预览包可能需要在“系统设置 → 隐私与安全性”中批准打开。

正式签名可通过 `APPLE_SIGNING_IDENTITY` 指定已导入当前钥匙串的 Developer ID 证书；应用与所有内置运行时使用同一身份。公证使用 Tauri 的 Apple 公证环境配置。发布正式 macOS 安装包前，应完成 Developer ID 签名、公证，并在下载后的应用上验证 Gatekeeper。

macOS 的 AI 命令使用 `/bin/bash --noprofile --norc`，优先使用包内 Node/Java，不继承模型凭据或 shell 配置。与 Windows 一样，这不是文件系统沙箱；命令拥有当前用户的文件权限。取消、超时和正常退出会结束命令进程组，命令不得自行脱离进程组成为后台服务。系统 HTTP/HTTPS 代理通过 `scutil --proxy` 读取，支持排除列表；PAC/WPAD 和纯 SOCKS 配置会给出不支持的提示。

## 独立构建

只需基本逻辑编辑与仿真时，可单独构建内置引擎版。构建会跳过 JDK、Logisim 和 Java 桥，保留 Node.js、材料阅读器和相应的许可文件。两个版本共用下载缓存。独立构建的资源、归档与检查结果放在 `.workbench-cache/standalone/` 下，`release/` 中的文件名带 `-standalone`。Tauri 的中间产物共用，请依次构建。

```sh
npm run package:desktop -- --standalone
npm run test:desktop -- --standalone
# Linux 另查 Debian 包的实际资源查找和重开
npm run test:desktop -- --standalone --deb
```

`product.json` 中的 `standalone: true` 让桌面端忽略其他安装遗留的 Logisim 路径。这个版本可以用一位引脚、基本逻辑门、常量、电源、地、隧道和顶层时钟搭图，保存为普通 `.circ`，进行交互仿真、向量检查和波形采样。同一文件内可以放置和旋转使用默认外观的子电路，并在仿真中进入不同实例查看内部信号。需要其他元件、自定义外观、子电路内部时钟、外部库或手动传播时，可以使用完整版，也可按下方步骤为便携版加装兼容包。`test:product` 检查的是默认包。

**原版外设库**　完整版、兼容包和独立 Python wheel 都包含 `native/vibe-peripherals.jar`。三者使用同一构建脚本、锁定的 Logisim-ITA 2.16 接口和 Java 8 目标版本。打包后运行拓扑、显存、鼠标、表达式和图片测试。完整版在 `product.json`、wheel 在 `native/peripherals.json` 中记录 `peripheralsJarSha256`，兼容包使用 `compatibility.json` 的成员摘要。导出前再次核对固定库，缺失或损坏时仍可导出可编辑工程。开发树需先运行 `npm run setup`，并提供 JDK 的 `javac` 和 `jar`。运行时覆盖项和工程内的其他 JAR 不会替换此库。

**打开 2.15 工程**　安装包和兼容包均不含 Logisim 2.15，也不会自动下载。仅使用内置引擎支持的简单逻辑仍可打开。需要原版元件、绘图或仿真时，在启动完整版或已加装兼容包的工作台前，将环境变量 `VIBE_LOGISIM_LEGACY_JAR` 设为可信的 Logisim 2.15 运行文件的完整路径。保留原文件名及扩展名，重启应用。首次使用会用随附的 Java 编译桥接，不需要系统 JDK。原工程仍按 2.15 读取，不会自动升级。

`VIBE_LOGISIM_JAR` 指向已知的 2.15.0.2 中文构建时，只用于 2.15 工程，其他工程继续使用随附的 2.16。其他 2.15 构建请使用专用变量。版本锁定清单的 `userProvided` 只记录已知构建的版本和校验值，不是下载项。

包含兼容运行时的包在构建时生成 2.16 的元件目录。`product.json` 中的 `builtinEditor: true` 启用内置编辑与自动仿真。能独立读取的一位逻辑图使用 Rust 进行编辑、查线、绘图和运算。选择原版仿真、使用超出支持范围的元件或加载外部库时，应用可调用配套的 Java 运行时。切换仿真引擎对后续运行生效。自定义 JAR 和缺少标记的开发环境继续使用原有的兼容读取路径。

### 为轻量便携版加装原版 Logisim

Windows x64 和 Linux x64 便携版支持独立兼容包。加装包包含裁剪的 Java、2.16 运行文件、桥接、目录、源码和许可。包内有可执行文件，使用与应用同一可信来源、相同版本和平台的归档，先核对 SHA-256。

1. 关闭应用。把兼容包解压到便携版的 `resources/workbench/`，检查 `resources/workbench/compatibility/compatibility.json` 存在。更换版本前先移走旧的 `compatibility` 文件夹。
2. 重启后，“仿真 → 仿真引擎”会出现“自动”和“原版”。保持“自动”时，支持的电路仍走内置引擎。需要原版时可直接在此切换。
3. 卸除时先关闭应用，再移走 `compatibility` 文件夹。工作区和工程文件保留。缺包、版本不匹配或关键文件缺失时仍能启动内置引擎。应用不从工程目录搜索运行时。

在目标平台上生成兼容包并用同一份草稿检查加装、错版、缺文件、修复和卸除。生成的归档和校验文件位于 `.workbench-cache/compatibility/release/`。验证需要先构建轻量便携版。

```sh
npm run package:desktop -- --standalone
npm run package:compatibility
npm run test:desktop -- --standalone --compatibility-pack
```

此方式只针对便携版。macOS 的签名应用和系统安装目录使用原有分发方式。

## 资源与状态

Windows 和 Linux 的固定 Temurin 21 用 `jlink --compress 1` 共享常量字符串，避免逐项 ZIP 压缩后再对整包压缩。这样能减小下载文件，展开后的 `lib/modules` 会更大。该参数已被 JDK 标为弃用，升级 JDK 时须复测运行时、安装包与展开占用。macOS 继续用 `zip-6`。

完整版和兼容包保留 Java 的 15 个模块、2.16 运行文件、编译器与桥接源码。JDK 地区数据覆盖原版声明的中文、英语、德语、希腊语、西班牙语、法语、意大利语、葡萄牙语和俄语，并保留原有许可文件。其他地区的日期、数字或名称可能使用回退格式。编译器不附带历史 API 签名库 `ct.sym`，自行调用 `javac --release 8` 的插件需要完整 JDK。

Java 桥接以 JAR 分发，避免“完整运行时摘要 + Java 包目录”让 Windows 自带解压器报 `0x80010135`。Windows 打包会检查内部文件路径不超过 140 字符，为解压位置预留空间；便携版仍建议放在较短目录（例如 `D:\Vibe`）。运行时也兼容旧版解压类目录。

| `workbench/` 资源目录内    | 内容                                   |
| -------------------------- | -------------------------------------- |
| `packages/agent-runtime/`  | 打包的 AI 进程、模型资料和电路参考知识 |
| `config/runtime-lock.json` | Java 与 Logisim 的版本锁定清单         |
| `node_modules/` | 资料读取使用的 PDF.js、字体和字符映射、解码器、原生画布与许可证 |
| `runtimes/node/`           | Node.js 与许可证                       |
| `runtimes/java/`           | 裁剪 Java 与原有法律声明               |
| `native/`                  | Logisim、桥接源码与预编译类            |
| `third-party/`             | 依赖许可证、包信息与 Logisim 对应源码  |
| `product.json`             | 平台、运行时版本及来源摘要             |

工作台的 PDF 阅读器和引用预览共用一套离线文件。前端构建检查锁定的阅读器版本与类型定义一致，开发服务器和桌面包都从 `/pdf-viewer/` 加载模块、worker、字体、字符映射和解码器。

包内 Node 的资料读取使用 PDF.js 的 legacy 模块和同目录 worker，保留字符映射、标准字体、ICC 与 WASM 目录及其许可证。Linux glibc x64 包只需对应的原生画布库。构建时把资料读取进程和这些依赖一起移到带空格与中文的临时目录，用包内 Node 读取含中文的 PDF、纯图像页和 PNG，并检查图像尺寸和像素。

资源整体可移动，缺失时明确失败。应用状态使用 Tauri 应用数据目录，工程源文件属于用户选择的文件夹。`VIBE_WORKBENCH_STATE` 可指定独立状态目录；`VIBE_WORKBENCH_RESOURCES` 可指定完整资源目录。它们都支持含空格和非 ASCII 字符的路径。

模型服务配置存于用户状态目录，不写入分发资源。应用更新只提示，不自动下载安装。

## 检查

`test:product` 将资源与宿主复制到仓库外的临时目录，清除子进程 `PATH` 中的系统运行时，检查包内 Node、Java、编辑和仿真。先验证两版预编译桥，再用不含预编译桥的临时副本，验证包内编译器能重建两版桥接。分别检查运行文件摘要、原版和 Rust 的计算结果。

`test:desktop` 解压便携包到含空格与非 ASCII 字符的路径，在独立状态中启动实际 Tauri 窗口。它检查前端挂载、IPC、原生逻辑门测试、内置运行时启动和关闭重开后的草稿身份。Linux 需要显示服务，CI 使用 Xvfb。`npm run test:desktop -- --deb` 另用 `dpkg-deb -x` 解出 Debian 包，从包内 `usr/bin` 启动，不设置资源路径覆盖，检查 `usr/lib/Vibe Logisim/workbench` 定位和重启恢复。该检查不安装系统包，也不执行维护脚本。这些检查不发送远端模型请求，也不代替交互体验检查。

macOS 检查从 ZIP 解压 `.app`，验证签名，并在不设置资源路径覆盖的情况下启动真正的包内程序，验证 `Contents/Resources/workbench` 定位。`npm run test:desktop -- --dmg` 另将实际 DMG 只读挂载、复制应用、卸载镜像，再验证启动和恢复。`node scripts/workbench/macos-command-check.mts` 检查真实 bash、中文路径、脚本修改、输出保存和取消/超时；资源构建也会用包内 Node/Java 再运行此检查。

Windows CI 还运行 `node scripts/workbench/verify-portable-paths.mts`，通过 Windows 自带 ZIP 组件将便携包解压到较深的目录，检查内部路径预算及 JAR 分发，再验证解压后的应用启动、仿真与重启恢复。

Windows CI 另从相同源码构建版本 `0.0.0` 的安装器，实际安装、升级到当前版本、重开、检查草稿恢复并卸载。必须先在同一任务中构建并验证当前版本；基线复用已经验证的产品资源和前端，只重新编译版本信息并生成安装器，避免重复下载、裁剪运行时和执行命令回归。它验证安装器升级流程，不代表历史版本数据迁移兼容性。检查使用正常资源查找，不覆盖用户的安装与状态目录。此脚本只能在临时 Windows CI 环境运行：

```sh
node scripts/workbench/package.mts --upgrade-baseline
npm run test:windows-install
```

手动运行分支完整构建或推送版本标签时，Windows 检查还会下载并校验 v26.11.4 安装器，使用独立临时目录安装它，升级到当前版本并重启。旧版需完成前端、仿真和运行时检查，升级后须保留原草稿标识及修订并通过当前版本的引擎与 SDK 检查。这项检查不涵盖个人服务设置或外部账号。

Windows 打包时用短程序核对两个仿真引擎的结果。完整的 [Windows 性能对照](../benchmarks/README.md#在-windows-上复测主线便携包)按需复用当前主线手动构建的 ZIP，不重新编译，也不参与版本发布。

`VIBE_WORKBENCH_INSTALL_CHECK` 只供上述检查使用，并要求显式绝对状态路径。正常启动不运行合成电路检查。

## 独立 Python SDK 与命令行

四个 wheel 都提供 Python 3.10+ 的 `vibelogisim` 包与同名命令，内置匹配平台的 `vibe-sdk`。常用元件建图、Rust 仿真、画面编辑和常规外设导出均可离线运行。随包外设库供收件人用原版打开工程，wheel 不包含 Java、Logisim-ITA 运行文件或 Node.js。需要原版环境的操作见 [Python 工程手册](../sdk/python/projects.md)。桌面程序继续使用自己的资源和语言绑定。

构建方法见 [Workbench 的 python-wheel 任务](../.github/workflows/native-workbench.yml)。构建机先用 `node scripts/workbench/setup.mts` 准备锁定的原版接口，并提供 JDK 17 及以上版本。使用 `--features standalone` 编译 release 服务，再用 `scripts/sdk/build-wheel.py` 从已跟踪的源码和指定二进制构建。平台标签为 `win_amd64`、`macosx_11_0_arm64`、`macosx_11_0_x86_64` 和 `manylinux_2_28_x86_64`。Linux 构建以 glibc 2.28 为目标，用 auditwheel 核对 ELF 依赖和符号版本后生成分发文件。

每个平台在新建的虚拟环境里从本地 wheel 离线安装，移除 Java、Node 与开发目录的查找路径，执行建图、检查、仿真、CLI、保存重开和导出。安装检查加上 `--check-ita` 时，另用原版读入导出的文件，核对图片、键鼠和另存重开。把四个文件下载到同一目录后，可在仓库根目录运行 `python scripts/sdk/verify-wheel.py dist 版本号` 校验文件集合和元数据，输出每个文件的 SHA-256。

## CI 与发布

[Workbench 工作流](../.github/workflows/native-workbench.yml) 负责检查、打包与发布。日常检查在 Linux 上并行执行 Rust 与契约、工作台与模型运行时、TypeScript SDK 与文档、Python SDK 与工具、原生集成五组测试，不使用付费模型。

| 触发方式 | 检查和产物 |
| --- | --- |
| PR 或推送到 `main` | 日常检查，不生成安装包 |
| 在 Actions 中选择 Workbench → Run workflow，指定候选分支 | 日常检查、Windows 回归与长路径检查，以及 Windows x64、Linux x64、macOS ARM 和 Intel 四平台的桌面包和 wheel 实装检查，保留可下载产物和报告 |
| 手动运行并勾选 `wheels_only` | 只构建和实装四个 wheel，跳过桌面打包与回归 |
| 新建并推送 `v<版本>` 标签 | 完整构建、回归与实包检查，成功后生成 GitHub Release 草稿 |
| 对同一标签手动运行并填写 `approve` 和 `review` | 核验并公开草稿，再向 PyPI 上传其中的 wheel，跳过编译和打包 |

手动分支构建用于按需预览。正式验收直接使用标签生成的草稿。同一 PR 的新提交会取消过期运行，同一标签的构建和发布共用并发组。

Linux 日常检查只在临时工作目录关闭 Rust 开发构建的调试信息、增量编译和第三方依赖优化，缩短冷构建时间。本地开发和桌面包的编译设置保持不变。

Rust 依赖使用 `Swatinem/rust-cache`，缓存按工具链、依赖和平台区分，不再每个提交保存一份完整副本。PR 也保留已编译依赖，包括后续测试或资源下载失败的情况，让失败重跑和后续提交能继续复用；缓存可见范围由 GitHub 的分支隔离规则控制。产品资源、安装包和用户状态均不缓存。首次运行或依赖变化时仍可能冷编译。

版本采用 `年.月.当月发布序号`，例如 `26.11.1`、`26.11.2`、`26.12.1`。每次发布递增序号，新功能和修复可以在同一版本交付。常规发布不使用 beta 或 rc 后缀；开发预览使用从相应分支手动构建的产物。

发布前执行：

```sh
npm run release:version -- 26.11.1
# 编写 docs/releases/v26.11.1.md 后检查
npm run release:version -- --check
```

该命令统一更新所有 npm 工作区、npm/Cargo 锁文件、Rust 工作区、Tauri 配置和 Python 包的 `pyproject.toml`。发布说明以最近一次发行版为比较基线，按“新增、改进、修复、升级说明”组织；没有内容的栏目省略。说明用户可见的变化、适用范围和必要的升级操作，避免内部实现过程、未经验证的效果描述及宣传用语。

### 验收草稿

推送指向待验收提交的版本标签。标签会立即可见，GitHub Release 保持草稿，PyPI 尚未上传。核对标签运行成功、提交正确、四平台报告通过。草稿含八个桌面包、四个 wheel 和列出这十二件文件的 `SHA256SUMS`。同名草稿或已公开版本不会被覆盖。

打开这次 Workbench 运行的 Summary。末尾列出草稿 ID、提交、清单的 SHA-256 和 `Review value`，并给出两条填好参数的命令。先用第一条下载草稿。需要 Python 3.11+、已登录且能读取草稿和 Actions 产物的 GitHub CLI，以及与标签对应的本地检出。以下示例中 `tag` 为完整版本标签，`review` 为 Summary 中的原值。

```sh
python3 -IB scripts/workbench/release.py inspect "$tag" "$review" "dist/reviewed-$tag"
```

该命令检查标签与当前提交、构建来源、草稿与附件 ID、发布说明、实际下载内容与清单。目标目录须为新目录。校验通过后，在该目录验收安装、运行、保存重开和 SDK 安装。验收不通过时保留现场，修复另用新版本。

### 上传草稿中断后如何恢复

若上传附件或验收记录时中断，在原标签运行里只重跑失败的 `draft` 作业，不要重跑整套构建。原平台产物保留七天。上传附件前，作业会把草稿 ID、标签对象、提交和清单摘要存为本次运行的 `release-draft-<标签>` 产物。重试会比对这份记录、原构建的每个文件和草稿已有附件，只补传缺项。附件已齐时仅重新生成验收记录。使用成功那次的 `Review value`。

如果创建草稿后尚未存好草稿 ID 就断线、原产物已过期，或 GitHub 已有同名附件但状态仍为 `starter` 或内容不符，作业会停止。保留原标签、草稿与运行记录供排查，不手动删除、替换附件或公开草稿。无法核实来源时，另用新版本重新验收。

### 公开已验收的文件

确定验收通过并获准公开后，使用同一次 Summary 的第二条命令。[`gh workflow run --ref`](https://cli.github.com/manual/gh_workflow_run) 必须指向对应标签。仅填分支、遗漏批准或验收值、同时选择 `wheels_only` 都无法发布。

```sh
gh workflow run native-workbench.yml --repo FIY-pc/vibe-logisim --ref "$tag" -f approve=true -f review="$review"
```

`review` 包含原标签运行的 Actions 产物 ID 和 `review.json` 的 SHA-256。工作流验证归档与运行身份，重新下载并核实全部附件，按原草稿 ID 公开。发布前后都会检查标签和文件身份。请在 Actions 保留该产物期间完成发布，验收值过期或内容变化时流程会停止。

独立的 `publish-pypi` 任务通过 [PyPI Trusted Publishing](https://docs.pypi.org/trusted-publishers/using-a-publisher/) 上传本次核验过的 wheel。PyPI 项目 `vibelogisim` 绑定发行仓库的 `native-workbench.yml` 和 `pypi` 环境，GitHub 环境仅允许匹配的版本标签。只有上传任务能申请 OIDC 身份。它不检出仓库，也不执行构建。

待上传的 wheel 使用仓库的默认产物保留期。若等待审批期间产物过期，或 GitHub 已公开但 PyPI 未完成，重新执行原批准命令，避免单独重跑上传任务。工作流核对已公开的同一份 Release 和 [PyPI 版本文件](https://docs.pypi.org/api/json/#get-a-release)，仅补传缺失的 wheel。文件已齐则跳过上传，若已有文件的名称、大小或摘要不符，或文件被撤回，立即停止。最后再用 `inspect` 下载至另一新目录，核对公开附件与 PyPI，并在全新环境执行 `python -m pip install --no-cache-dir "vibelogisim==${tag#v}"`。

每个安装包和便携包都包含 Logisim 对应源码与依赖许可证，详见 [第三方组件](../THIRD_PARTY.md)。历史版本的实现与说明保存在对应 Git 标签。
