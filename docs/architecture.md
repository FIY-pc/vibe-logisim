# 架构

工作台持有正在编辑的文档、撤销历史和现场仿真。文件脚本可独立运行，也可连接工作台。客户端管理会话和显示，电路语义由 Rust 公共服务与运行时提供。

## 模块

| 模块                                                            | 语言                     | 职责                                                                            |
| --------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------- |
| [crates/circuit-services](../crates/circuit-services/) | Rust | 独立文件和内存分支共用的草稿、接线、片段、实验与工程操作 |
| [crates/circuit-sdk](../crates/circuit-sdk/) | Rust | 命令行、标准流、本机工作区发现和连接 |
| [sdk/python](../sdk/python/) | Python | 工程、实例、实验、脚本与 CLI |
| [sdk/typescript](../sdk/typescript/) | TypeScript | Node 工程和实验、桌面连接、工作台客户端与事件订阅 |
| [plugins/codex](../plugins/codex/) | Python、Markdown | 将本机开发库提供给用户已有的会话 |
| [crates/circuit-document](../crates/circuit-document/README.md) | Rust                     | `.circ` 文件本身：解析与原样回写、对象 ID、修订、编辑、撤销、保存、历史、文件夹 |
| [crates/logisim-runtime](../crates/logisim-runtime/README.md)   | Rust + Java              | 真实 Logisim 运行时：观察连通、元件目录、属性、元件符号、渲染、仿真会话         |
| [crates/workbench-host](../crates/workbench-host/README.md)     | Rust                     | 唯一拥有工作区的进程：请求词汇与规则、状态目录、事件、AI 进程的生命周期         |
| [apps/workbench](../apps/workbench/README.md)                   | TypeScript、React、Tauri | 窗口：按领域分文件夹的界面状态与交互，不含任何业务规则                          |
| [packages/agent-runtime](../packages/agent-runtime/README.md)   | TypeScript、Node         | AI 回合：模型服务、按文件夹的对话、工具；每个工具调用都是一次宿主请求           |
| [packages/circuit-diagnostics](../packages/circuit-diagnostics/README.md)             | TypeScript               | 只读电路几何诊断，不做布局、不修改文件                                      |
| [scripts/workbench](../scripts/workbench/README.md)             | TypeScript               | 开发、验证、打包脚本                                                            |

`circuit-document` 定义编辑和修订。`logisim-runtime` 提供电气语义、绘制与仿真。`circuit-services` 在两者上提供电路操作。独立绑定和 `workbench-host` 都使用这些能力。桌面壳持有 Host，并为本机脚本提供同一套标准流入口。React 通过 TypeScript SDK 连接 Host。领域层不依赖窗口、特定模型或对话客户端。

普通程序从 Python 的 `vibelogisim` 或 Node 的 `@vibe-logisim/sdk/node` 进入。Project 持有独立文件，Client 连接已获准的工作台，Desktop 只使用单次邀请授予的能力。TS 根包的 `createClient(transport)` 为持有工作台传输的应用提供宿主能力。两种普通绑定都在各自进程中保留实验记录，离线重判不会重启模拟器。

[电路服务的操作定义](../crates/circuit-services/src/contract.rs)提供普通程序的操作名、作用域、必填字段、结果基本形状与协议版本。两端按同一清单生成代码，标准流入口在分派前检查版本和参数。接线意图、整端驱动和定义比较由共享底层处理。脚本控制流、回调和离线报告保留本地实现，用[跨语言互操作测试](../sdk/typescript/test/interop.mts)与[协议测试](../sdk/typescript/test/contracts.mts)检查。

## 主要数据流

1. **人编辑。** 窗口动作构造 `{op, …}` → `Host::dispatch` → `Document::edit`（带调用方读到的修订）→ 按自动保存设置写回源文件 → 记录历史 → 宿主把新修订的逐电路差异随 `width-errors` 一次往返推给 Java 常驻工程 → 返回只含改动电路的 `change`、`selection` 和宽度冲突 → 窗口把它并进打开的文档 → 画布在下一帧用缓存的元件符号重画（缺的种类发一次 `symbols`，见 [rendering.md](rendering.md)）。提交的连线、删除、移动在回复到达前先画出手势本身的结果，其余不预测。移动照 Logisim：拖动时选中的对象跟着指针走，不等任何请求（要画重布的导线最多一个 `movePreview` 在飞）；松手是一次 `edit move`，Java 对当前修订跑 Logisim 的 `MoveGesture.forceRequest`，平移和它加删的导线作为一个撤销步「移动 N 个对象」应用，落到导线上就接通；按住 Shift 拖动不保持连接。
2. **观察。** 宿主把请求的修订（`Revision`）从内存交给 `Native`，不落盘：Java 常驻工程已在这个修订就只发请求，有能就地套用的旧修订就连同逐电路差异（`Revision::changes`）一起发，否则发整份字节 → Java 读取端口、位网、边界 → JSON 按修订缓存在常驻工程旁。连通面板和信号追踪读 `connections`（只读选中对象所在的位网），整理和 AI 的连接检查读 `observe`；画面、命中测试和端口标记用 `symbols` 录下的包围盒和端口，不等观察。仿真和 AI 验证的独立 JVM 从标准输入拿同样的字节。
3. **内置助手回合。** 窗口 `agent{method:"ask"}` → 宿主 → sidecar 标准输入 → `TurnRunner` 流式调用模型 → 工具以 `{kind:"host"}` 发宿主请求，走和人编辑完全相同的 `dispatch`；sidecar 不留文档，每个工具调用问宿主要它需要的那个定义。宿主把每个变化作为 `change` 事件广播，窗口按修订叠上（AI 的这次编辑也一样）→ 对话事件回窗口 `agent` 主题。每回合开始和结束各记一次文件夹检查点，窗口收到 `files-changed`，用户可整回合撤销。
4. **现场仿真。** 工作台通过 TS 客户端启动、驱动和订阅现场运行。Host 按编辑内容协调状态更新。独立实验拥有各自的输入、时钟和运行状态。
5. **外部编辑。** 打开磁盘文件用 `Project.open`。读取已开放的窗口用 `Project.attach`。后者按窗口、文档身份、修订、依赖和当前视图取得内存分支。在同一套草稿上试改和实验，`apply` 时由 Host 核对目标，再经普通历史、自动保存和变更事件交给窗口。一次性邀请另有只读与提议权限。
6. **集成。** 工作台在「助手设置」中显示本机 Codex 的可用状态。登录检测与电路授权相互独立，用户在同一条目中管理电路访问。外部客户端持有对话和命令授权。工作台持有电路和编辑历史。Codex 集成通过本机技能定位 CLI 和 Python 包，连接标识随本次连接生效。工作台在发现、接入和后续请求时核对标识。断开会使各窗口中旧脚本的后续请求失效。独立 SDK 程序的本机访问单独管理。
7. **接续桌面对话。** 工作台按工程在内存中保留接回的链接和草稿。点开标题优先列出当前工程的对话。用户选择「从 Codex 打开对话…」后才会搜索其他本机对话。已接回的 Codex 对话按链接去重。选择对话或粘贴链接后，右栏在可见时通过本机 app-server 分别读取历史和待发队列。历史优先使用图片引用，附图进入视野后再按原消息中的位置读取。若一页内联图片超出容量，缩小同一游标的读取范围。单条仍过大时，预览可略去图片数据，保留原文和标识。添加、修改和撤回以队列项 ID 和回执为准，修改前重读原文。仅在明确不支持添加接口时尝试旧版 `codex queue`。工作台只在原工作区唤起由自己创建的对话，本端执行时可停止和审批。创建时先写标题，再由创建连接保存本次模型和思考深度，恢复时沿用 Codex 保存的选择。工作台不根据历史状态推断其他客户端是否退出。重复读到同一条待发消息时，可手动打开原对话，不重发。桌面端临时待发列表与服务队列可能不同。接续对话不改变电路授权，明确附上选区才会为这句生成电路引用。
8. **对话工作目录。** 单文件的对话保存在 Codex，工作台在本机记录目录与对话的对应关系。新电路首次保存为新文件时，Host 在保存成功后将文件关联到原有的独立工作目录。另存已有文件或覆盖其他文件不转移原绑定。打开工程文件夹时仍按文件夹身份解析。工作台为新对话记录目录身份，续接前核对目录和会话路径。

## 全局规则，各在一处实现

- 对象 ID 是位置：元件 `c<x>_<y>`（负号写 `m`，同锚点第二个加 `_2`），导线 `w<n>` 按文件顺序。由 `circuit-document` 定义，窗口、AI、脚本和 Java 都照此寻址：宿主推修订时给 Java 每个元件的 id 和每条导线的端点，Java 的每条回答都带文档 id，没有第二套 id，也不按几何互相翻译。
- 每个修改请求带调用方读到的修订，不匹配整条拒绝（`StaleRevision`），没有部分生效。`circuit-document` 检查，宿主透传。
- 磁盘文件和当前文档可处于不同修订。工作台检测源文件变动，干净文档可重载，未保存的编辑不能被外部改写静默覆盖。
- `Host::dispatch` 串行处理写操作，记录文档历史和恢复信息。结构编辑默认仅自动保存项目文件夹内的文件。设置可改为手动保存或自动保存所有已有文件。首次保存仍须用户选择路径。
- 仿真寿命绑定修订：`Host::reconcile`。
- 内置助手能调用哪些操作：`api/*.rs` 里每个 op 的 `Meta::agent()`，其余一律 `NotAllowed`。
- 内置助手对话的作用域是文件夹 ID：sidecar 从宿主 `status.folder` 取。
- Rust 提供宿主类型。运行 `npm run contracts` 生成 TS SDK 类型与编辑 schema，`npm run check:contracts` 校验。
- 错误文案在错误产生处定义，面向用户、中文：宿主 `ErrorCode`、Java 桥接的字符串、AI 工具的 `CircuitToolError`。上层只展示，不翻译、不包装。

## 改东西去哪里

- 新的宿主操作：在 `crates/workbench-host/src/api/<领域>.rs` 加一个变体并声明 `Meta`，实现放进对应领域目录，跑 `npm run contracts`，再在窗口或 sidecar 使用。
- 独立客户端优先复用 SDK、命令行和示例。内置助手的工具注册在 `packages/agent-runtime/src/tools/`。
- 新的界面：放进 `apps/workbench/src/<领域>/`，状态进该领域的 store，跨领域只经过 `app/` 或 `shared/`。
- 修改电气行为前先核对 `crates/logisim-runtime` 的原生实现、兼容引擎和差异用例。
