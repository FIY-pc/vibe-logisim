# 开发

应用入口为 `apps/workbench`，使用 Rust、Tauri 2、React 和 TypeScript。

## 电路开发库

[安装 Python SDK 并运行首个示例](../sdk/python/README.md)。构建目标为 `cargo build --locked -p vibe-circuit-sdk`。命令行后端与桌面使用相同的工程模型、原生观察和接线检查。

[TypeScript SDK](../sdk/typescript/README.md) 的构建命令为 `npm --prefix sdk/typescript run build`。先构建 `cargo build --locked -p vibe-workbench-host --bin vibe-workbench-host`，再运行 `npm --prefix sdk/typescript test`，可以验证两个客户端对同一份文档与仿真的访问。跨语言用例需 Python 3.10+ 和 Node.js 24。用 `npm run contracts` 同步两端生成文件，`npm run check:contracts` 检查差异。Linux 下可另设 `VIBE_TEST_DESKTOP` 指向便携目录中的可执行文件，使用 Xvfb 和 xdotool 在临时工作区核对提交、撤销、重做和手动保存。

## 启动

安装 Node.js 24（24.15.0 及以上）、rustup 和 JDK 17+，以及 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。Rust 版本由 `rust-toolchain.toml` 固定。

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

可用 `npm run test:interactions -- --shrink-target` 复现漏点。它只在本次浏览器页面把有效点击区域缩到单元格中央的 32×32。中心点击应通过，右边缘点击后的焦点断言应失败，命令以非零状态结束。去掉参数即可重新检查正常布局。

`npm run test:editor-browser` 构建工作台并在 Chromium 中打开生产页面，连接本机 Rust 宿主和 Java 运行时。先完成 `npm run setup`。检查会使用临时状态和回环端口，覆盖元件搜索、拖放与布线、属性提交与撤销、组合逻辑粘贴、弹窗返回、窄窗侧栏及文件夹写入恢复。它会延迟部分请求、模拟一次读取失败，并检查实际修订和临时文件，不调用模型。

桌面 WebView 的原生拖动、系统输入法和文件对话框需要另行实窗复测。更新交互时，从用户看到的目标区域开始操作，检查下一个按键的焦点和执行后的电路或文件。

开发状态、外部运行时和分发资源不进入 Git。详细配置、持久化边界、分发命令和验证范围见 [工作台开发参考](native-workbench.md)，模块划分见 [架构](architecture.md)，每个模块目录下的 README 写明它的接口、不变量和待办。
