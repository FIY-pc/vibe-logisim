# 用 Node 操作工程与调用 Workbench Host

[入门](README.md) · [安装与运行](README.md#先跑一条直连线) · [时钟与测量](simulation.md) · [API](api.md)

其他 ESM 工程可以安装本地已构建的包，从 `@vibe-logisim/sdk/node` 导入。把包复制到别处时，将 `VIBE_SDK_BIN` 指向配套的 `vibe-sdk`，或设置桌面可执行文件 `VIBE_SDK_APP` 与配套的 `VIBE_WORKBENCH_RESOURCES`。程序与服务在请求时检查协议版本。版本不匹配请一起更新。浏览器只使用根入口和宿主提供的传输通道。

用[直连线示例](README.md#先跑一条直连线)检查后，即使关掉工程，仍能在这个程序里用 `report.withExpected("Y", {1: 0})` 只改一处预期，得到新报告。保留其他检查，复用原读数。改过电路则用 `await report.sequence.check(newCircuit)` [重新验证](timing.md#关掉工程后再换一套要求)。

想把失败交给另一个程序[重放](timing.md#关掉工程后再换一套要求)时，先保存要检查的版本，再用 `Project.open` 打开它并测量。保存草稿不会把已有读数关联到新文件。

## 从现象找方法

`await main.simulate()` 会开始一次独立实验。查看已经运行的工作台时用 [doc.sample](api.md#attachedprojectsample)。在编辑器中从 `sim.read` 的类型提示查起，或在 [Node API](api.md#simulation) 查方法和选项。下面两条命令使用随包示例，默认只在临时目录创建电路。

```sh
node sdk/typescript/examples/peripherals.mjs
node sdk/typescript/examples/ram.mjs
```

第一条比较实时刷新和信号变化时刷新。第二条检查两个实例的存储字，需要完整运行环境或兼容包。两者都能在[仿真指南](timing.md)里找到对应解释。TypeScript 源码用 `@vibe-logisim/sdk/node` 时，输入、返回值和编辑器提示来自随包的类型声明。

## 在电路中添加外设

下面的代码在一个新草稿的 `main` 上放置按钮和自定义面板（Custom Panel）。`io.display(...)` 创建这块面板，表达式使用面板实际输入的名字。

```js
const io = main.peripherals;
const button = await io.button([180, 100], {label: "Push", key: "Space"});
const screen = await io.display([350, 100], {
  inputs: {B: 1},
  size: [320, 180],
  screen: {x: 70, y: -160, extent: 680},
  layers: [{kind: "text", id: "caption", x: 160, y: 90,
            content: "B = {B}", size: 16, color: "#000000"}],
});
await main.connect(await button.out, (await screen.signals).B);
await screen.updateLayer("caption", {content: "Active = {B}"});
```

`size` 是画面像素分辨率。`screen` 的类型是 `ScreenPlacement`，三个数都用电路坐标。左上角相对第一脚的偏移量 `x` 和 `y` 各为 −131070 到 131070，长边 `extent` 为 40 到 65535。短边按分辨率比例计算，挡住接线端时会自动让开。省略 `screen` 可自动摆放。

`await io.mouse([180, 240])` 返回具有 x、y、buttons、valid 四个输出的鼠标。它只向所在实例提供信号，不会增加子电路的外部引脚。用 `await mouse.attach(screen)` 选择操作区域，输出仍通过普通导线接入电路。图片用 `await io.importImage(path)` 加入草稿并取得相对路径。ROM 元件用 `await rom.load(words)` 替换内容，传入 `{ at: 0 }` 可从指定字地址局部更新。按钮状态和时钟在实验中改变，保存工程只写入定义。

### 把数据写入显存

在草稿里用 `await io.pixelScreen([300, 100])` 放置 64×64 的 RGB332 像素屏，或用 `await io.textScreen([300, 100], { bits: 16 })` 放置 40×25 彩色字符屏。返回对象的 `signals` 给出 Addr、Data、WE、Clk、Clr 五个接线点。地址从左上角开始，按行排列。

在像素屏上试一次写入。让 Clr 保持 0，把 Addr 设为 64，Data 设为 `0xE0`，WE 置 1，然后让 Clk 从 0 变为 1。第二行第一个像素应变红。回到 WE 为 0 后改变数据，像素保持原色。将 Clr 拉高会立即清屏。仿真时从已应用的工程取得对应实例的屏幕，用 `(await sim.vram(screen))[64]` 核对该像素的存储值。保存工程只保留屏幕规格与接线。

## 从文件或桌面指出一处电路

下面的函数可同时用于独立文件和桌面文档。图片只写入新文件，`highlight` 和 `mark` 接受单个元件、端口、导线或这些对象的数组，须来自同一份工程的同一实例。端口查询需要运行时，返回 Promise。

```js
import { Project, Client } from "./sdk/typescript/dist/node.js";

async function explain(page, path) {
  const wire = page.wire("w1");
  const mark = await page.one("NOT Gate").out;
  await page.picture(path, { highlight: wire, mark });
  return { wire, mark };
}

const file = await Project.open("sdk/typescript/examples/inverter.circ");
try {
  await explain(file.main, "file.png");
} finally {
  file.close();
}
```

在工作台中打开同一个反相器示例。在「文件 → 外部连接」允许本机程序接入后，把下面的代码接到上面的脚本末尾。一个 Client 可同时接入多个窗口。关闭 Client 会释放它的查询和文档连接，保留集成设置和已经生成的位置。

```js
const client = new Client();
try {
  const doc = await client.attach(); // 只有一个可接入的窗口时
  const { wire, mark } = await explain(doc.main, "desktop.png");
  const url = await client.location(wire, { mark });
  console.log(`[反相器输出](${url})`);
} finally {
  client.close();
}
```

多窗口先用 `await client.windows()` 查找，再用 `await client.attach({window})` 或 `await client.attach({path})` 指定。收到从画布复制的一处 VL# 引用时，可以直接用 `await client.attach({reference: text})`。只看当时选区可用 `await client.reference(text, {image: "original.png"})`，不需要接入工程。原文档不在前台或内容改变时，引用仍可能读到，接入会被拒绝。

`doc.referenced` 保存原处。用 `let c = doc.circuit(ref.root)` 和 `for (const id of ref.instance) c = c.component(id).inside` 沿原实例路径进入，其中 `ref` 取自 `doc.referenced`。直接通过电路名打开的是定义。只想指出一处时用 `client.location(wire)`，用户要求现在演示时可用 `await client.show(wire)` 立即显示。工作台只在首次创建位置时启动本机定位服务。链接只对原连接、原窗口、原文档及相同内容和依赖有效，每个连接保留最近 128 处。浏览器有时需要再点一次按钮。Esc 可回到原处。

## 调用自己的 Workbench Host

桌面应用在窗口内注入 Tauri IPC。下面的 Node 示例连接单独启动的本机开发 Host，只能看到那个进程的工作区。

在仓库根目录安装项目依赖后，用 Node 24 构建本地 ESM 包和类型声明。

```sh
npm --prefix sdk/typescript run build
npm run host
```

其他 ESM 工程可以从本地路径安装已构建的 `sdk/typescript` 包，并从 `@vibe-logisim/sdk` 导入。运行时只需该包中的 `package.json` 和 `dist/`。

在仓库根目录另开终端运行下面的示例。将 `HOST` 设为启动日志中的地址，将 `CIRCUIT` 设为带输入 D 和输出 Q 的反相器文件的绝对路径。

```sh
node --input-type=module <<'JS'
import { createClient, httpTransport } from "./sdk/typescript/dist/index.js";
const client = createClient(httpTransport(process.env.HOST));
const doc = await client.open(process.env.CIRCUIT);
const main = client.circuit(doc, doc.main);
const result = await main.simulate([
  { inputs: { D: 0 }, expected: { Q: 1 } },
  { inputs: { D: 1 }, expected: { Q: 0 } },
], { engine: "auto" });
console.table(result.rows);
JS
```

也可以直接运行仓库里的完整示例 `sdk/typescript/test/headless.mts`。它会在临时目录创建反相器、启动独立 Host，让两个客户端编辑同一份草稿、撤销重做、读取端口、运行实验、驱动同一次仿真，最后保存并重开。跨语言测试另需 Python 3.10 或更高版本，用同一电路比较 Python 与 Node 返回的几何及图片。使用仓库的开发环境和 `target/debug/vibe-workbench-host`。

```sh
cargo build -p vibe-workbench-host -p vibe-circuit-sdk --bins
npm --prefix sdk/typescript test
```

## 修改草稿

`openFolder(path)` 打开工程，`open(path)` 打开文件。`status()` 返回工作区快照，`read(id)` 读取指定文档的最新快照，包含尚未保存的内容。`circuit(doc, name)` 固定文档 ID、修订和电路名。切换标签不会改变这次操作的目标。

```ts
import { applyDocumentChange } from "./sdk/typescript/dist/index.js";

const sheet = doc.circuits.find((c) => c.name === doc.main)!;
const output = sheet.components.find((c) => c.attributes.label === "Q")!;
const { change } = await main.edit({
  kind: "attributes",
  id: output.id,
  values: { label: "Y" },
});
const next = applyDocumentChange(doc, change) ?? (await client.read(doc.id));
const renamed = client.circuit(next, next.main);
```

使用新快照继续修改、`undo(next)`、`redo(next)` 或 `save(next)`。保存沿用 Host 的工程与自动保存设置。另存时可用 `client.request({op: "saveTarget", path})` 查询目标文件的修订，传给 `save(next, { path, target_revision })`。

请求失败抛出 [`HostError`](host-api.md#hosterror)。收到 `STALE_REVISION` 后重新读取文档并检查目标。SDK 不会将基于旧图的编辑自动重放在新图上。

## 实验和现场

- `simulate`、`trace` 和 `check` 在指定修订上运行隔离实验。可用 `connections` 读取端口和位网，用 `render` 取得 PNG 及视口。
- `start` 启动 Host 的交互仿真，可能替换已有运行。只想观察时，通过 `subscribe` 收到当前的 `simulation` 事件和运行 ID。
- `drive` 发出一条现场命令并等待读数。要单独处理回执或连续发送命令，可通过 `request` 发送 `simulationCommand`，再调用 `readFrame(run, receipt.commandSequence)`。两者均返回命令序号至少达到该回执的画面，可能已包含其他参与者的后续操作。等待画面默认超时 30 秒。

```ts
const input = sheet.components.find((c) => c.attributes.label === "D")!;
const run = await renamed.start({ engine: "auto" });
try {
  const frame = await client.drive(run, {
    kind: "input",
    componentId: input.id,
    bits: "1",
  });
  console.log(frame.components[output.id].ports[0]);
} finally {
  await client.stop(run);
}
```

同一客户端的监听者共享一条事件流。`const stop = client.subscribe(listener)` 开始监听，调用 `stop()` 取消。收到 `resync` 后应重新读取工作区快照。订阅期间 `latestFrame()` 提供已经合并增量的元件读数、波形和内存页。没有当前画面时返回 `null`。

## 重跑时序检查

`check` 接受[用例 JSON](timing.md) 的原文。读取现有文件时直接传入文本，保留重复字段供 Host 检查。下面在带有 D、CLK 两个输入和输出 Q 的电路上核对一次同时写入。

```ts
import type { Sequence } from "./sdk/typescript/dist/index.js";

const plan: Sequence = {
  ticks: 1,
  inputs: { D: 0, CLK: 0 },
  events: [{ tick: 1, values: { D: 1, CLK: 1 } }],
  watches: [{ driver: "Q", expected: [{ tick: 1, value: 1 }] }],
};
const report = await client.circuit(doc, doc.main).check(JSON.stringify(plan));
if (report.kind === "timing") {
  console.log(report.engine, report.completed, report.passed);
  console.table(report.checks);
}
```

初值先稳定。第 0 步直接处理事件，此后每步先推进电路自带的时钟。每个事件写入后等待稳定，同一步所有事件完成后才采样。`values` 一次驱动全部列出的输入。若要让 D 先稳定再触发上升沿，写成两个事件 `[{ "tick": 1, "input": "D", "value": 1 }, { "tick": 1, "input": "CLK", "value": 1 }]`。接线有传播延迟时，两种写法可能得到不同结果。

每个输入每步只允许改一次，`values` 至少含一项，每个键计一次输入变化。本地时序用例限 1–2048 步、1–128 个端口、4096 次输入变化和含第 0 步的 8192 个采样值。每个端口都需要预期。底层 `trace` 同样支持两种事件，并允许在一步内用多个单独事件形成脉冲。

`pin` 观察唯一的同名输出引脚，`driver` 从该引脚沿电气连接查找唯一、等宽、同位序的驱动端。悬空、多驱动或位序不符时拒绝执行。`component` 和 `port` 固定观察指定地址。三种写法每次选一种。改图后用新快照重跑，在 `targets` 和 `checks` 中查看此次实际测到的元件与端口。

`document` 是当前 Host 的文档 ID。`origin: "desktop"` 表示使用工作台的内存版本，`dirty` 表示检查开始时是否有未保存修改。`revision` 和 `dependencies` 分别标识电路内容和外部库内容。`engine` 是实际执行的引擎。`completed` 只表示是否完成，核对结果还需查看通过项数、失败项及未采到的预期。

## 接入其他传输

实现 [`Transport`](host-api.md#transport) 的请求和订阅方法后交给 `createClient`。可参考仓库的 `apps/workbench/src/shared/transport.ts` 和 [HTTP/SSE](host-api.md#httptransport)。公共入口为 `@vibe-logisim/sdk`。`request` 接受 Rust 生成的请求联合类型，常用回复在 [Reply](host-api.md#reply) 中按请求推断，其余返回 `unknown`。运行 `npm run contracts` 更新生成文件，`npm run check:contracts` 检查差异。
