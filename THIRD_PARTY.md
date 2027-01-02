# 第三方组件

本项目源码以 [GPL-3.0](LICENSE) 发布。依赖的原有许可不因本仓库许可证而改变。npm 与 Cargo 锁文件固定应用依赖；`config/runtime-lock.json` 和 `scripts/workbench/runtime-lock.json` 固定下载运行时的版本、来源与 SHA-256。

| 组件                                      | 用途与许可                                                    | 随包材料                                                        |
| ----------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------- |
| Tauri 2                                   | 桌面窗口与系统集成，MIT / Apache-2.0                          | Rust 依赖遵循 Cargo 锁文件；源码中的许可证声明保留              |
| React、Lucide、react-markdown、remark-gfm | 界面、图标和 Markdown 显示，各依赖保留原有 MIT / ISC 等许可证 | `third-party/frontend/` 包含前端依赖信息与许可证                |
| PDF.js                                    | 本地 PDF 阅读，Apache-2.0                                     | 前端资源随应用提供，许可证位于 `third-party/frontend/`          |
| OOXML Core | 从 Excel 工作簿导入真值表，Apache-2.0。其声明的依赖 mtx-decompressor 采用 MPL-2.0 | `third-party/frontend/` 保留 LICENSE、NOTICE 和依赖许可；[字体解压器源码](https://github.com/ChristopherVR/mtx-decompressor) |
| Node.js                                   | 独立 AI 运行时进程，MIT 及其包含的第三方许可                  | `runtimes/node/LICENSE`                                         |
| Pi SDK                                    | 内置模型协议与工具回合，MIT                                   | `third-party/node/` 中的包信息和许可证                          |
| Models.dev                                | 模型名称与能力元数据，MIT                                     | 随 AI 运行时保留快照与许可证；不决定模型服务实际可用的模型      |
| Eclipse Temurin                           | Java 运行时，GPL-2.0 with Classpath Exception 及其第三方许可  | 裁剪后的 `runtimes/java/legal/`                                 |
| [logisim-rs](https://github.com/Zebraine/logisim-rs/tree/1d9f3dc0e10e1ba2882b0d4768d73b8a2134da2f) | logisim-core 组合逻辑综合、logisim-sim 仿真、logisim-plugin 及 logisim-plugin-api，MIT | `third-party/logisim-rs/LICENSE` |
| zerocopy、zerocopy-derive | logisim-plugin-api 依赖，MIT | `third-party/zerocopy/LICENSE` |
| wasmi、wasmi_core、wasmi_collections、wasmi_ir、wasmparser、libm、spin | 仿真依赖，前五项使用 Apache-2.0，后两项使用 MIT | `third-party/logisim-sim-dependencies/LICENSE` |
| tiny-skia、tiny-skia-path、arrayref、arrayvec、strict-num、ttf-parser | 电路图绘制和字形解析。前两项使用 BSD-3-Clause，arrayref 使用 BSD-2-Clause，后三项使用 MIT | 来源和许可随应用保存在 `third-party/circuit-rendering/LICENSE` |
| ttf-noto-sans 与 Noto Sans Regular 1.04 uh | 嵌入字体。Rust 封装和该版本字体均使用 Apache-2.0 | `third-party/circuit-rendering/LICENSE` |
| Logisim-ITA 2.16.2.2                      | 电路加载、绘制与仿真，GPL-3.0                                 | `native/Logisim-ITA.jar` 与 `third-party/logisim/source.tar.gz` |

上表中的路径相对于应用的 `workbench` 资源目录。Windows 便携包将其放在 `resources/workbench`；安装程序使用系统应用资源目录。第三方 Node 依赖的版本和许可证信息分别列于 `third-party/node/packages.json` 与 `third-party/frontend/packages.json`。

Python wheel 在 `vibelogisim-*.dist-info/licenses/LICENSE-circuit-rendering.txt` 中附带上述绘图组件和字体的署名及许可。

Logisim 对应源码来自 [v2.16.2.2 标签](https://github.com/Logisim-Ita/Logisim/tree/v2.16.2.2)，完整版与兼容包保留该归档的源码、构建脚本和许可证，仅移除 `Compiled/Logisim-ITA.jar` 和 `Compiled/Logisim-ITA.exe` 两个上游构建产物。`config/runtime-lock.json` 记录原始下载摘要，包内清单记录实际随附的归档摘要。

应用不附带 Logisim 2.15。需要该版本的用户可以通过 `VIBE_LOGISIM_LEGACY_JAR` 指定已有的运行文件。`VIBE_LOGISIM_JAR` 也能识别已知的 2.15.0.2 中文构建。自备运行文件及外部组件库遵循各自许可，不自动进入应用分发包。

桥接代码（随包提供源码，位于 `native/src`）包含三个取自 Logisim-ITA 2.16.2.2（GPL-3.0）的类。`com.cburch.logisim.circuit.WireRepair` 改进了载入时查找导线分割点的方法，结果与原版相同。`com.cburch.logisim.tools.move.SearchNode` 允许移动元件时在负坐标区域搜索接线路径。`com.cburch.logisim.tools.move.AvoidanceMap` 修正了负坐标区域的元件避让范围。桥接类在类路径上排在运行文件之前，载入时替代运行文件里的同名类。运行文件本身不作修改。

Windows 的 Java 启动程序附加 UTF-8 进程代码页声明，以支持非 ASCII 安装路径。此修改会使原签名失效；具体改动记录随 Java 运行时提供。Windows WebView2 与 Linux WebKitGTK 使用操作系统提供的 WebView，不包含在便携包内。

macOS 包使用系统 WKWebView。内置 Node、裁剪后的 Java 和原生扩展重新签名，原供应商签名可能被替换；未配置 Developer ID 时使用 ad-hoc 本地签名。许可证与法律声明仍原样保留。资源位于 `Vibe Logisim.app/Contents/Resources/workbench`。
