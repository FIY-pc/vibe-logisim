# 画布渲染

编辑和运行画面都由窗口用 Canvas2D 合成。Java 用 Logisim 的 `CircuitWires.draw` 和 `Component.draw` 录制矢量指令。编辑时按元件种类录制，运行时按当前实例的状态绘制，后续帧只发变化。

## 谁画什么

| 内容 | 谁画 | 从哪来 |
| --- | --- | --- |
| 元件 | 窗口回放录下的矢量指令 | 宿主 `symbols`：每个 (library, name, attributes) 一份 `{bounds, ink, ports, ops}`，相对元件位置（指令表和录制器见 [logisim-runtime README](../crates/logisim-runtime/README.md) 的 Symbols 一节） |
| 导线、交点 | 窗口按 `CircuitWires.draw` 的规则直接画 | 文档视图里的导线端点 |
| 线宽冲突的导线 | 窗口画成 `#ff7b00`（Logisim 的 `Value.WIDTH_ERROR_COLOR`） | 编辑、撤销、重做回复里的 `widthErrors`（每个改动的电路一份），和新画面同一帧画；还没有回复带过的电路（刚打开、重读）由第一次 `symbols` 带 |
| 网格 | canvas 下面的 SVG | — |
| 选择框、端口标记、布线中的线、框选、移动时的改线 | canvas 上面的 SVG 交互层 | 窗口状态、`movePreview` |
| 运行中的仿真 | 窗口画运行时录下的导线、交点和每个元件（代替上面三行的导线、交点和元件） | 仿真 `state` 事件的 `paint`（下面「运行中的画面」） |
| 给 AI 看的图（`render`、`interfaceRender`、`historyPreview`） | Java 的 PNG（`CircuitRenderer`） | 不变 |

导线用宽 3 的黑线，圆头圆角。静态画面沿用原生 `WireRepair` 先合并再分段的顺序。某点只有两个方向相反的共线端点、没有元件端口时，先按一条直线处理。此时另一根完整导线横穿也不画接点，点击能选中同一直线的各段。两条线都在交点分段、支线止于干线或交点有元件端口时，保留接点。对保留的候选位置，导线端数加上穿过的导线数的两倍，再加元件端口数，超过 2 且有导线时画 8×8 的实心圆点。原文件中的线段和端点不变。

## 代码

都在 `apps/workbench/src/editor/`：

- `symbols.ts`：符号缓存和请求（`useSymbols`、`symbolId`、`templateKey`、`keepSymbols`）。
- `paint.ts`：把指令编译成 `Program`、`buildScene`（元件、导线、交点、包围盒、端口）、`paintFrame`（画一帧）。
- `CanvasPicture.tsx`：`<canvas>`；平移、缩放和轻量的仿真变化可在提交时重画，连续变化按动画帧合并。设备像素比变化、录下的图片加载完都会重画。
- `geometry.ts`：命中测试、框选、适合视图，全读 scene 里的包围盒（来自符号的 `bounds`；种类还不知道时用 `fallbackBounds`）。
- `useConnections.ts`：连接面板和信号追踪要用时才发 `connections`，只读选中对象和追踪点所在的网络。
- `usePlacementQueue.ts`：放置的点击排队提交。
- `Canvas.tsx`：交互（指针、键盘、工具、拖动、提交）和把上面这些拼成一帧。

## 一帧怎么画

`paintFrame(canvas, frame, dpr)`：

- `k = view.scale × dpr` 是每个单位的设备像素数；原点 `(-view.x·k, -view.y·k)` 取整到整设备像素，100% 时和 Logisim 自己的像素格对齐。
- 墨迹盒（`ink`，指令可能碰到的范围）在视口外的元件不画。
- 填充、文字、图片在符号空间回放（`setTransform(k, 0, 0, k, x, y)`）。
- 描边在设备空间按 Java2D 的描边规整化规则摆点。路径端点移到所在设备像素中心 `floor(d) + 0.5`。二次曲线的控制点平移前后两个端点调整量的平均，三次曲线的两个控制点分别跟随前后端点。闭合后当前调整量回到起点的调整量。导线中心同样取 `floor(d) + 0.5`。填充、字号、文本、图像和交点圆点保留原变换。
- 「更多 → 加速画布绘制」默认开启，关闭后按精确亚像素原点区分描边，在下一次动画帧绘制。设置只影响本机绘制，切换时重画，不写工程或改变命中坐标。此选项不切换浏览器的 GPU 后端。
- 开启时，每种符号在每个比例下按设备像素复用描边。同一轴上，原点小数部分增大时，每个端点的像素编号只增不减，因此一组端点的像素位移之和相同时，各端点都落在相同的像素上。横纵轴分别计算，至多处理合计 64 个互异的轴坐标。复杂或极大轮廓保留精确原点。同一比例下每个 `Program` 最多保留 256 组描边，比例或设置改变即清空。
- 矩形、圆角矩形、椭圆、弧按 Java 的路径迭代器（`RectIterator`：M 加四段 L 回到起点再 Z；`RoundRectIterator`、`EllipseIterator` 的 KAPPA 控制点、`ArcIterator` 每段不超过 90°）展开成同样的点，再规整化，所以描边落在和 Logisim 一样的像素上。
- Java 的 0 宽描边画成 1 个设备像素；虚线长度和相位乘 k。
- `U` 指令：形状门的输入线只在那一点有连接时才画（Logisim 打印视图的行为）。`buildScene` 按文档算：那一点的导线端、穿过的导线、别的元件端口，去掉这个元件自己的端口后大于 0 才画。
- 文字：Java 的逻辑字体 Dialog/SansSerif 换成平台的 sans（Windows Arial + SimSun，macOS Lucida Grande，其他 fontconfig 的 sans-serif），`(x, y)` 是基线左端。Java 有 hinting 和整数字宽，浏览器没有，文字会差一两个像素；中文字形高低差 1 px。接受。Logisim 在非 100% 时按当前缩放重新量文字，这里等比缩放，放大和高 DPI 下反而更清楚。
- 画不出来的种类（`symbols` 回了 `{error}`）在它的大概位置画红色虚线框。
- 运行中（`frame.live`）：不画文档的导线和交点，画运行时给的，同样按颜色一条路径；每个元件先用运行时给它录的指令（编译结果按指令列表对象缓存，同一副样子的元件共用一份），没有的（画不出来的）用种类的符号。

100% 下和 Logisim 自己画的位图（`CircuitRenderer` 在 scale 1 出的 PNG）逐像素比：文字之外有差的像素在 126 万里约 120–150 个，剩下的是字体光栅化。

## 缓存与失效

- 键：`JSON [library 或 "", name, 按名字排好的属性]`（`symbolId`）。缓存按文档 id 分开（`DocumentSymbols`）；`paletteIdentity` 变了整份丢；文档不在打开列表里了也丢（`editor/actions.ts` 的 `watchSymbols` 跟着打开的文档调 `keepSymbols`）。
- 子电路的符号（library 为空）记着录它时的电路定义对象。编辑回复的 `DocumentChange` 里出现的电路会换成新对象，于是用它的实例的符号算缺失、重新问；新答复到之前继续用旧图（`latest`），不闪。
- `symbols` 只在缺种类时发：当前电路所有元件，加放置幻影和排队中放置的模板键（`extra`），只带缺的键。一个电路还没有回复带过线宽冲突（刚打开、重读）时，一个不缺也发一次，为了它的 `widthErrors`。打开一页是一次往返；之后编辑一次只有编辑本身的请求，出了新种类才多一次 `symbols`。
- 请求失败：这些键在这个修订内不再问，下个修订再问。被拒 `STALE_REVISION` 且窗口还停在那个修订，调 `onStale`（`CanvasRegion` 重读工作区，不报错）；别的错误报出来。
- 一个电路第一次显示，等它所有种类都答复过一次再画、再适合视图，不出半张图；之后的改动不等。

## 编辑时画面怎么变

- 平移缩放只改视口。每个滚轮事件按自己的锚点在上一个视口上缩放。加速开启时，同一场景和画布尺寸下，如果上次绘图不超过 8 ms，窗口可见且没有待绘制帧，第一次视口或仿真画面变化与 SVG 网格同次提交。刷新前的后续变化合并到下一次动画帧。开始或结束仿真、拖动元件时的预览、尺寸变化、图片加载和设备像素比变化继续按帧绘制。8 ms 为避免耗时图面阻塞交互的经验值，取 60 Hz 帧时长的约一半。
- 提交的编辑（连线、删除、移动）：手势的结果（新线、隐藏删掉的对象、移到新位置的对象）立刻画在当前修订上，编辑回复（只带改动电路的 `DocumentChange`）到了就换成新修订的画面。线宽冲突的点在回复里，和新画面一起变色。种类变了的元件（改属性、放了新种类）等为新种类发的那次 `symbols`，期间用旧图。
- 移动：拖动中选中的元件和导线按位移画在新位置，不依赖任何请求；`movePreview`（同时只有一个在路上，见 `useMovePreview.ts`）回来 Java 用 Logisim 自己的 `MoveGesture` 算出的改线：要删的线不画，要加的线用强调色画在交互层。松手发 `edit move`，worker 对这个修订跑一次 `MoveGesture.forceRequest`，平移和它给的加/删导线作为一次编辑应用（一个撤销步）；落到导线或端口上就接通，拖开靠加的线保持连接（Shift 拖动不保持），和 Logisim 一样。
- 仿真中移线时，运行时的一段长线可能覆盖文件里的几段短线。按同一行或列扣除正在移动的区间，保留其余部分的仿真颜色。
- 放置：幻影画模板键的符号（`template` 不再回 PNG，窗口把幻影的键并进 `symbols` 请求）。每次点击排队，按顺序从上一个放置产生的修订提交，提交完成前幻影留在点的位置。
- 撤销、重做、AI 的改动：和编辑回复一样，`DocumentChange` 到了就画。

## observe 不在出图路径上

画面、命中测试、端口标记、适合视图、连接面板都不读 observe。连接面板和信号追踪读 `connections`（`useConnections`）：请求带选中元件和导线的 id、追踪点击的位置，回答是 observe 的 focus 里这些对象要的那部分（它们所在的位网络、网络上的元件端口、经过的导线束和导线，见 [logisim-runtime README](../crates/logisim-runtime/README.md) 的 Connections 一节）；同一修订里每个种子只读一次，答复累加，不挡画面；被拒 `STALE_REVISION` 同样走 `onStale`。整页 observe 只剩 AI 的工具、窗口的「整理」和对话里的观察引用在读。

## 数字

Release 宿主，生产构建，headless Chrome 1600×1000，课程工程的 713 件页面：

- 打开页面：一次 `symbols`，369 种、请求 60 KB、回复 175 KB（gzip 13 KB），宿主 11–28 ms；点击到画面出现 63–72 ms（dpr 1 / 2，含第一次编译符号的 20–27 ms）。
- 平移缩放：适合视图和 100% 下都是 60 fps（dpr 2），主线程每帧 3–6 ms；100% 时画一帧 0.4–0.6 ms。
- 编辑，从输入到新画面画进 canvas：手势结果在下一帧（3–14 ms）；带上回复的画面：连线 36–39、删除 32–35、放置 49、改属性 46–67、撤销 43–44 ms（线宽冲突并进回复之前量的，回复现在多 4–10 ms，下面）；移动松手到新画面 64 ms（之前 76–94；移动请求本身 28 ms），拖动中已经画在新位置，一次拖动发 3 次 `movePreview`、同时最多一个在路上。Vite 开发构建的窗口移动要 140 ms，多的是 React 开发构建整窗重渲染，生产构建没有。
- 选中一个元件：一次 `connections`，3–72 KB（寄存器一类端口多的元件最大），宿主 2–4 ms，这个修订第一次读要先建网络索引，再多 5–7 ms；以前是整页 observe，3.6 MB、宿主 140 ms（同修订再读 17–21 ms），窗口还要解析 3.6 MB。（调试宿主、Vite 开发服务器量的。）

`scripts/workbench/editing-latency.mts`（合成的课程尺寸工程，713 件页，p50，release 宿主）：编辑一次一个请求，回复到了就是带线宽冲突的完整新画面：移动 26、连线 21、放置 23、删除 20、改属性 22 ms（调试宿主 34 / 24 / 27 / 24 / 27；修订从内存直接推给 worker 之前是 174 / 44 / 53 / 38 / 59）；整页 `symbols` 11 ms（446 种，184 KB）。回复里多的 4–10 ms 是让 worker 跟上新修订、算冲突（读文件 2、就地应用 3–5、`width-errors` 不到 1 ms；移动本来就要 worker 做连通检查，只多 1 ms），以前这一步在之后为冲突发的那次 `symbols` 里：那时回复先到（连线 12 / 14、放置 16 / 19、删除 11 / 14、改属性 16 / 21 ms），冲突颜色要到连线 19 / 25、放置 24 / 31、删除 17 / 23、改属性 24 / 32 ms 才对。选中一个元件的 `connections` 6 / 10 ms、9 / 13 KB，同修订再选 2 / 3 ms；整页 observe 40 / 75 ms。改这条路径之前（编辑 + 视口 PNG）是 60 / 79、45 / 51、56 / 55、44 / 48、53 / 58 ms，还不含 webview 解码 PNG。

## 测量

```sh
cargo build --release -p vibe-workbench-host
VIBE_WORKBENCH_RESOURCES="$PWD" VIBE_VERIFY_HOST="$PWD/target/release/vibe-workbench-host" \
  node scripts/workbench/editing-latency.mts 10            # 350 件页
VIBE_WORKBENCH_RESOURCES="$PWD" VIBE_VERIFY_HOST="$PWD/target/release/vibe-workbench-host" \
  node scripts/workbench/editing-latency.mts 10 core_c     # 713 件页
```

宿主带 `VIBE_WORKBENCH_TIMING=1` 时每个请求在 stderr 打一行 `timing <op> <总>ms <阶段>=<ms> …`，脚本最后汇总各阶段 p50。窗口一侧的帧率和输入到出图要在真实浏览器里量：浏览器预览窗格不在前台时 `requestAnimationFrame` 被节流到 4 fps 甚至暂停，量不准，用 headless Chrome（playwright-core）开生产构建（`vite preview`，宿主要用 `VIBE_WORKBENCH_DEV_PORT` 放行它的端口）。

## 运行中的画面

运行中画面上的一切都来自运行时，窗口不推算任何值：

- Java（`CircuitSession` 的帧线程，`CircuitPaint`）：没有变化时等待。手动单步、输入或切换实例后立即唤醒采样，连续自动时钟合并变化，上一帧发出至少 16 ms 后再采。持锁期间用 `RecordingGraphics2D` 录两样：导线和交点（经 `circuit` 包里的桥类 `WirePaint` 调包私有的 `CircuitWires.draw`，按 Logisim 自己的规则上色：值的颜色、线宽冲突 `#ff7b00`、整张网络无效时的灰），和每个元件（`ComponentDrawContext` 的 printView=false、`showState`、`showColor`，每个元件在自己的 `g.create()` 上，坐标相对元件位置，指令和 `symbols` 的完全相同，真实电路回答连接问题，所以没有 `U`）。和上次发出的逐根线、逐个点、逐个元件的指令串比较，只把变了的放进帧：`<paint>{"wires":[[x1,y1,x2,y2,color],…],"dots":[[x,y,color],…],"components":[[[id,…],[op,…]],…]}</paint>`。同一帧内，元件局部绘图指令完全相同的只传一份，仍逐个保留 ID。Rust 宿主也能读旧版按 ID 传指令的格式。帧的 `full` 属性标出全量帧：启动后的第一帧、每次 `view` 换实例后的第一帧，画面、元件值、波形都从头给。`captureMs` 是持锁录制的时间，`encodeMs` 是比较、拼 JSON 和 XML 的时间。
- 两个随包运行时在自动传播完成后可复用同一实例的普通门、引脚和时钟的录制。除端口值外，引脚要核对送出值和收到值，时钟要核对自身输出。短接时导线可能一直是 E，显示内容仍会变化。缓存最多保留 8192 项，端口与指令字符串合计限制为约 209 万字符。复位、切换实例、手动传播、待传播或振荡会清空复用状态。读取内部状态失败、运行时不匹配、存储器、子电路或其他未核对的元件仍完整录制。导线与交点每帧重新录制。
- 宿主（`logisim-runtime` 的 `simulation/run.rs`、`paint.rs`）：run 把每帧叠进自己唯一的一份最新状态（元件端口值、画面、波形、存储器页），再把这一帧转成 `frame` 事件广播：导线和交点按颜色分组成坐标数组，变了的元件只发它的指令列表编号。run 的画面给每条指令、每个指令列表编一次号（全量帧从 0 起，之后接着编），事件只带上一个事件之后新编号的，所以同种元件长得一样只发一份列表，元件变回以前的样子（隧道随值变色、寄存器显示的值）只发一个编号。整幅带着所有还记得的编号；编号攒到开始编号时画面的三倍以上，run 把画面从头重编，这一帧作为全量帧发出。订阅（包括页面重载后的新订阅）先拿到由最新状态拼出的整幅（`run` + 全量 `frame`），之后按序拿 Java 的每一帧；落后太多的订阅从整幅重来。
- 窗口（`simulation/actions.ts` 的 `onEvent`）：每个 `frame` 事件的 `paint` 按顺序叠进 `paint`（导线、交点按坐标的 Map，元件 id 到指令列表，接着编号的指令表和列表表），全量的从头来；同一个编号始终是同一个数组，`paint.ts` 编译过的列表不用重编；`live(state, view)`（run 的文档、修订、电路、实例路径和画布显示的一致）成立时，`CanvasRegion` 把它作为 `Frame.live` 交给 `paintFrame`。仅更新时钟读数、命令回执或波形时，保留原画面。画面覆盖整个电路，平移缩放只重画，不发请求，边缘不会露出静态图。`pending`/`pressed` 的标记、操作输入的命中仍在 SVG 层和编辑器的包围盒上。
- 运行画面是 Logisim 画布的样子，不是打印视图：带形状的门画出全部输入线，引脚、探针、寄存器、显示器画出值。（改之前的 PNG 帧用了 printView=true，`getShowState()` = `!printView && showState`，所以运行帧从来没画出过值：导线全黑、引脚没有数字。）
- 按 F6 留存时先等已发出的手动命令到达画面。窗口用 `observationPrepare {run, circuit, instancePath}` 取得一帧完整的绘图指令和一次性 `token`，宿主同时冻结该帧读数和波形。自动时钟照常运行。每个运行只留一帧待用，30 秒后、切换实例、结束运行或再次准备时失效。
- 窗口用当时的视口和工程几何重新绘制这一帧，排除 SVG 标记、鼠标预览和未提交的拖动。隐藏画布继承编辑器的文字样式，白底合成后通过 `observationCapture {token, imageData, title}` 存为 PNG，宿主上限 8 MB。失效的标识不会改用最新帧。未传标识的旧调用仍读取最新数据，外部附图没有帧一致性保证。无图记录的 `observationImage` 报「这条观察没有留存画面」。

数字（调试宿主 + Vite 开发构建，Chrome 1600×1000、dpr 1.5，课程工程 713 件的流水线页，Java 25）：

- 启动：机器空闲时从按下「启动仿真」到画面画进 canvas 0.70–0.79 s（含起 JVM；只算 JVM 0.68–0.73 s，打包带的 Java 21 0.81 s；另有重负载程序在跑时 0.8–1.3 s）。JVM 里载入工程约 0.44 s；字体、文字排版和 XML 输出和载入工程并行预热，第一帧录制从 0.3–0.4 s 降到约 0.1 s。
- 整幅（启动后、订阅、重载、换实例回到根电路）：110 KB，其中 `paint` 77 KB（999 根线、约 1220 条指令、385 个列表），端口值 33 KB；进 ALU 子电路实例的第一帧 17 KB，点下到收到 111 ms。
- 每个时钟周期（2 Hz）：下降沿的事件 4 KB（`paint` 0.7 KB，端口值 3 KB）；程序在跑时上升沿 15–30 KB（`paint` 5–10 KB，端口值 10–21 KB）；程序停下后每个事件约 4 KB。256 Hz 时每秒约 50 个事件、177 KB/s；4096 Hz 从复位跑程序时每秒 34 个事件、295 KB/s，前 3000 个 tick 里重编号两次（各一个 111 KB 的全量帧）。
- 按钮按下到画出 21–54 ms，点时钟 36 ms，RAM 写一个字 57 ms。
- Java 每帧录制 `captureMs` p50 2.5、偶发最大 13 ms；`encodeMs` p50 1.4 ms。
- 窗口每帧重画：100% p50 0.3–0.7 ms；整页在画面里（8%）p50 2.6 ms。运行中平移缩放 32 次手势 36 次重画、p50 0.6 ms，没有请求。

## 还没做

- 程序在跑时，上升沿事件的大头是端口值（10–21 KB，画面 5–10 KB）。窗口只在连接面板、输入和波形里用到端口值，可以按需读，或者把值写短（现在每位一个字符）。
- 选中对象一直留着时，每次编辑之后为新修订再读一次 `connections`（小请求，在回复之后，不挡画面）。
- 外部 jar 内容变了而 `<lib>` 没变时 `paletteIdentity` 不变，窗口不会丢那份缓存（宿主会重启 worker）；画不出的种类也一直缓存到调色板变化。
