# 开发

应用入口为 `apps/workbench`，使用 Rust、Tauri 2、React 和 TypeScript。

## 启动

安装 Node.js 24、rustup 和 JDK 17+，以及 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。Rust 版本由 `rust-toolchain.toml` 固定。

macOS 开发需要 Xcode Command Line Tools（`xcode-select --install`）。Apple Silicon 和 Intel 分别在对应架构的 Mac 上构建；`npm run package:desktop` 自行下载锁定的 JDK 和 Node.js，分发包不依赖用户安装这些运行时。

```sh
npm ci
npm run setup
npm run desktop
```

浏览器开发运行 `npm run dev`。它同时启动 React 开发服务器和本机 Rust 宿主。桌面使用 Tauri IPC；浏览器使用回环地址 HTTP/SSE，两者调用同一应用宿主。

## 修改与验证

- 界面与交互：`apps/workbench/src`。
- 文档、保存和恢复：`crates/circuit-document`。
- 应用命令、会话归属：`crates/workbench-host`。
- 原生元件、连接和仿真：`crates/logisim-runtime`。
- 模型连接、工具与会话：`packages/agent-runtime`。

命令类型在 Rust 中定义；修改后执行 `npm run contracts`，生成 TypeScript 与模型编辑 schema。`npm run check:contracts` 检查生成文件是否一致。

`npm run check` 检查 TypeScript，`npm run test:core` 检查文档边界，`npm run test:native` 使用临时电路和真实 Java 运行时检查跨进程行为。`npm run test:ui` 验证 React 的交互状态与异步边界，`npm run test:compatibility` 检查外部库、自定义外观与合成大电路。代理网络、资料引用和内置运行时指令检查使用 `npm run test:runtime`。这些命令不调用远端模型。

`npm run test:interactions` 在 Chromium 中加载实际组件和工作台样式，按可见格子的中心及边缘坐标点击，检查键盘焦点、移格、改值、撤销和空表达式行高。默认使用本机 Chrome，也可用 `BROWSER_PATH` 指定 Chromium 可执行文件，或先执行 `npx playwright install chromium` 再设 `BROWSER_CHANNEL=chromium`。检查使用内存中的样例数据，无需启动宿主。

`npm run test:editor-browser` 在同一浏览器环境中构建并打开工作台，连接真实 Rust 宿主和 Java 运行时，检查元件搜索、切换工具、弹窗与画布的连续操作。先完成 `npm run setup`，检查会使用临时状态和本机空闲端口，不调用模型。

开发状态、外部运行时和分发资源不进入 Git。详细配置、持久化边界、分发命令和验证范围见 [工作台开发参考](native-workbench.md)，模块划分见 [架构](architecture.md)，每个模块目录下的 README 写明它的接口、不变量和待办。
