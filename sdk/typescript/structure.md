# 用 Node 读取、修改并交还一张电路

使用 Node 24 和配套的 `vibe-sdk`，安装方式见 [TypeScript SDK](README.md)。下例中的 `using` 在离开当前作用域时释放工程或草稿。所有可能访问运行时的操作都要 `await`，包括第一次读取端口。

修改元件前，用 `await component.properties()` 查询当前配置下的属性名、实际值（含默认值）、能否编辑和可选值。例如寄存器的 `width` 有 `value`、`editable` 和 `choices` 三项。值按文件中的字符串格式返回。空的 `choices` 表示没有列出选项，写入仍要经过校验。原文件中未识别的属性会保留在 `attributes` 中。

## 从已有信号加一个输出

下面给反相器的输入信号增加一个输出端 Copy。源文件保持不变。将示例放在仓库根目录的 `.mjs` 文件中，先构建 SDK，再运行一次。

```js
import { Project } from "./sdk/typescript/dist/node.js";

using project = await Project.open("sdk/typescript/examples/inverter.circ");
using draft = await project.edit();
const page = draft.main;
const before = await page.snapshot({ otherDefinitions: true });
const input = await page.signal("A");
const copy = await page.output("Copy", [280, 180]);
await page.connect(input, copy, { tapX: 130 });
await before.assertPreserved(page);
await page.picture("branch.png", { highlight: await input.wires, mark: copy });

{
  await using run = await page.simulate();
  for (const A of [0, 1]) {
    const row = await run.set({ A });
    if (row.read("Copy") !== A || row.read("Y") !== 1 - A) {
      throw new Error("新增分支或原有输出的值不符");
    }
  }
}

await project.apply(draft, { title: "增加输入观察点" });
await project.save("sdk/typescript/examples/with-copy.circ");
```

`apply` 把已经检查过的草稿作为一次可撤销修改应用到当前工程，成功后草稿关闭。未应用就离开 `using` 作用域会放弃修改。也可显式 `await draft.discard()`。独立工程只有调用 `save` 或 `export` 才写工程文件。上例需要新的同目录目标文件和新的 PNG 文件，重复执行请另选文件名。

只需查一次窗口、读取引用或接入一个文档时，可以用 `await Project.windows()`、`await Project.reference(text)`、`await Project.attach({ window })`。要生成指向工作台的位置链接或同时管理多份文档时使用同一个 `Client`。

接入桌面后，`await client.attach()` 返回的文档也支持 `edit` 和 `apply`。工作台负责历史记录、自动保存和运行中的仿真。应用返回回执，若 `detached` 为真，说明本次改动已经应用，后续需要重新接入。请勿重复提交。作为外部程序，不能替工作台保存、导出或撤销。

## 找到定义、实例和接线

- `Project.inspect(path)` 只读文件记录，缺库时也能读元件、属性和导线，无法查询电气连接。运行时可能执行外部库代码。确认库的来源可信后才用 `Project.open(path, { trustLibraries: true })`。
- `project.circuits` 枚举所有电路，`project.circuit(name)` 指向一张定义。`page.find("Register", { label: "PC", attributes: { width: 8 } })` 返回全部匹配项。`one` 要求唯一。按坐标可用 `{ at: [x, y] }`。按当前修订的编号，用 `page.component(id)`、`page.wire(id)`。
- `part.inside` 进入这个实例，适合追踪、仿真观察和局部图片。`part.definition` 指向共享定义，编辑它会影响所有使用该定义的实例。只想改一个实例时，对草稿中的目标调用 `const isolated = await part.specialize("MyCell")`，再改 `isolated.definition`。嵌套实例沿选中的路径隔离。
- 同一份草稿、同一实例里重复查到的同一有效对象可以用 `===` 比较。删除后在同一点重放元件会得到新对象。更新元件配置或子图接口后重新取端口。每次改图后重新取导线。不同草稿或文件中的对象不能混用，读到 `STALE_REVISION` 时请先检查最新内容，再选择操作对象。
- `part.location` 是放置点，`await part.bounds` 是运行时测出的外形矩形。`await part.port(0)`、`await part.port("d")` 分别按编号或名称定位。`await part.inputs` 返回输入端口，`await part.out` 要求唯一输出。分线器有 `await split.port("trunk")` 和从零开始的 `await split.branch(i)`。
- `await ram.port("clock")` 取得时钟脚。`await page.adjacent(clk, { kind: "RAM", end: "clock" })` 可查时钟线是否确实接到这个角色。分离总线 RAM 的端口依次是 `dataOut`、`address`、`chipSelect`、`load`、`clear`、`clock`、`store`、`dataIn`。共用总线的 RAM 用双向 `data` 取代 `dataOut`，没有 `store` 和 `dataIn`，异步型也没有 `clock`。ROM 有前三个端口。只给已核对的原生实现标注这些角色。

| 要知道的事                     | 调用                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| 哪些端口驱动或接收这条信号     | `await port.drivers`、`await port.loads`，每项的 `bits` 是“当前位、对端位”数对           |
| 哪个驱动可直接当成整个端口的值 | `await port.source`，必须唯一、同宽、同序                                                |
| 现有图上可以从哪里引线         | `await page.signal("Y")` 或 `await page.signal("Y", { bit: 0 })`，可能返回现有分线器端口 |
| 两端是否逐位同序相连           | `await page.sameNet(a, b)`，未确定的位网会报错                                           |
| 有哪些整组相邻元件             | `await page.adjacent(port, { kind: "Register", end: "d" })`                              |
| 一位上有哪些接点               | `await port.bit(0).contacts`，包括无源接点及自身。位网编号只对当前修订有效               |
| 能沿铜线走到哪些文档导线       | `await port.wires`，停在隧道和分线器处                                                   |
| 哪里存在位宽冲突               | `await page.widthErrors`                                                                 |

例如 Y 只读两位输入 A 的高位。`(await y.drivers)[0].bits` 是 `[[0, 1]]`。整组 `y.source` 会报 `UNRESOLVED`，在分线器支路上仍能通过 `page.signal("Y")` 找到一位的接线端。

## 核对草稿图和实测行

`await draft.picture("draft.png")` 默认画草稿主图。独立工程的 `picture` 也默认画主图，接入的桌面文档默认画当前图。指定定义可传 `{ circuit: "Cell" }`。要核对实测行，用 `await draft.picture("row.png", { row: report.rows[0] })`。读数须来自同一份草稿的相同修订及依赖。

只看局部时，从对应层级的电路对象调用 `await page.picture("local.png", { highlight: wires, mark: port })`。元件、端口和导线必须属于同一实例。图片回执的 `focus.instance` 记录从根定义进入的路径，`focus.items` 包含标记及其位置。可通过 `complete` 检查是否覆盖了请求范围。

## 从空白开始，批量摆放和布线

```js
import { Project } from "@vibe-logisim/sdk/node";

using project = await Project.new();
using draft = await project.edit();
const page = draft.main;
await page.draw((group) => {
  group.input("A", [60, 100]);
  group.place("NOT Gate", [200, 100], {
    library: "#Gates",
    attributes: { size: 20 },
  });
  group.output("Y", [280, 100]);
});

const gate = page.one("NOT Gate");
const source = await page.pin("A").out;
const sink = await page.pin("Y").port(0);
const [entry] = await gate.inputs;
const output = await gate.out;
await page.route((group) => {
  group.connect(source, entry);
  group.connect(output, sink);
});
await project.apply(draft);
await project.save("inverter.circ");
```

`draw` 把已确定坐标的元件和折线作为一次修改，组内 `group.connect([x1,y1], [x2,y2], ...)` 使用明确折点。单独绘制可用 `page.wire(start, end, ...)`。坐标支持整数对或 `{ x, y }`。

`route` 按端口成批布线。可混用 `group.connect(source, target)` 和 `group.replaceInput(target, source)`。其中一条失败时整组都不应用。单条用 `await page.connect(source, target, options)` 或 `await page.replaceInput(target, source, options)`。

| 走线要求               | options                                                          |
| ---------------------- | ---------------------------------------------------------------- |
| 自动找路               | 省略                                                             |
| 从现有横线的指定列分支 | `{ tapX: 130 }`，从竖线指定行分支用 `tapY`                       |
| 明确分支点和全部折点   | `{ tap: [130,100], via: [[130,180]] }`                           |
| 经过指定列或行         | `{ x: 200 }` 或 `{ y: 180 }`                                     |
| 同时指定行列和起始方向 | `{ x: 200, y: 180, first: "horizontal" }`，先竖走用 `"vertical"` |

`tapX`、`tapY`、`tap` 只选一种。显式折点 `via` 和按行列转向不能混用。已有其他接收端时，`replaceInput` 只更换目标的私有支路。在某个输入前插入新元件可用 `await page.insertBefore(sink, "NOT Gate", [240,100], { library: "#Gates", attributes: { size: 20 }, entry: 1, output: 0 })`。若元件已放好，`await page.insertAfter(source, { entry, output })` 将其接在源端与原有各分支之间。

## 检查原有设计

`const before = await page.snapshot({ otherDefinitions: true })` 同时记录本图接线、实体、导线覆盖及其他定义。默认只检查本图和工程依赖。快照可在原文件关闭后使用。

```js
const change = await before.diff(page);
console.log(
  change.added,
  change.removedWires,
  change.joins,
  change.driverChanges,
);
change.assertPreserved({ rewire: sink });
```

这里的 `sink` 必须是改动前选中的端口。`rewire` 允许更换该接收端的私有支路和驱动，`reroute` 只放宽走线路径。可传单个端口或端口数组。两项均省略时允许增加负载，原元件、走线覆盖、相连的各位及其驱动必须保留。尚有位宽冲突时，局部接线可能成功，但整图快照会拒绝给出无法确认的结论。功能仍应通过不同输入单独测试。

## 复用已有定义或一块局部电路

- `await draft.addCircuit("Cell")` 新建定义。`await page.place(cell, [300,200])` 放置同一草稿的定义。
- `await Project.newFromCircuit(path, { circuit: "Cell", name: "Copy" })` 从现有定义和它的依赖新建独立工程。`await draft.importCircuit(path, { circuit: "CPU", rename: { Cell: "Cell2" } })` 将已保存的定义及依赖导入当前独立工程草稿。也能传已保存工程中的 Circuit。遇到同名定义、缺库、端口或位映射变化时先检查来源和目标。
- `await cell.symbol` 读取封装。`await cell.setSymbol({ ports: { D: [100,140], Q: [220,140] }, anchor: [100,140], shapes: [{ tag: "rect", x: 100, y: 100, width: 120, height: 80 }] })` 指定实际引脚的位置和外形。编辑会重接每处父图实例，再检查接线和元件重叠。改完用 `await instance.port("Q")` 重新取端口。给已有实例的定义增加引脚时，新端口须保持空闲。移除、改位宽或方向会影响已有实例时拒绝修改。封装编辑和实例重接需要兼容运行时。
- `const moved = await gate.move([20, 0])` 按偏移移动并取回新位置的元件。`await page.move([gate, wire], [20, 0])` 一次平移多项，移动后重新取得对象。默认保留连接，冲突或无法验证时整次失败。明确希望留下原线时可以传 `{ detach: true }`。
- `place`、`draw` 和 `update` 主动写入的属性按元件当前配置检查，读回规范值。未知属性会使该次操作失败，包括整批 draw。读取已有文件仍保留未知字段。
- `await page.fragment([a, b])` 默认保留能证明完全属于选中元件的导线。也可用第二个参数 `{ wires: [...] }` 指定。片段的 `inputs`、`outputs` 和 `connections` 逐位描述切开后两侧的接点、驱动和落点。用 `part.net(port.bit(0))` 查询其中一位。

下面接在反相器草稿中取出 `gate`、`entry`、`output` 之后运行。片段实验可以给切开的空闲输入添加临时引脚，原图保持不变。

```js
const part = await page.fragment(gate);
{
  await using trial = await part.simulate({
    drives: { D: entry },
    observe: { Q: output },
  });
  console.log((await trial.set({ D: 1 })).read("Q"));
}
const cell = await part.extract("Invert", {
  inputs: { D: [entry, [60, 100]] },
  outputs: { Q: [output, [280, 100]] },
});
```

每条引脚描述以端口开头，后接折点和最终放置点。默认只复制成新定义，原图保留。要把原片段就地换成子图实例，增加 `replaceAt` 放置点，保留全部内部线并指定所有跨界引脚。任何编辑后都需重新选取片段。

## 保存和重开

独立工程支持 `await project.undo()`、`await project.redo()`、`await project.source()`。`await project.save()` 保存到来源，已有文件的另存目标必须是同目录新文件。`await project.export("design.zip")` 将当前设计和依赖打包到新文件。回执的 `logisim` 在没有交互元件时为 `null`，否则返回原版副本入口或不能转换的原因。请保留副本所在的整个目录，[详见交付说明](../python/export.md)。若来源或依赖被其他程序修改，先打开最新版本核对，再决定怎样处理草稿。保存后请重新 `Project.open`，检查端口、换输入运行并确认原功能仍在。

## 在草稿中调整已有工程

`const stage = await draft.renameCircuit("Cell", "Stage")` 更新引用和主图名称，返回新的定义。同名重建不会让旧定义重新生效。`await draft.setMain(stage)` 切主图，`await draft.deleteCircuit("Unused")` 只能删除未被使用且并非最后一张的定义。三者也接受草稿中的定义对象。一起应用只产生一次撤销。

`await draft.main.place("RAM", [600, 100], { library: "#Memory" })` 会补齐所需的内置库，失败不留声明。可显式调用 `await draft.addLibrary("#Memory")`。已保存的独立工程可用 `const library = await draft.linkLibrary("cells.circ", { trustLibraries: true })` 链接外部文件，随后用 `{ library }` 放置库中的元件。相对路径从工程目录计算。仅在核实来源后使用，库及其依赖可能执行外部代码。撤销后库被替换，重做会失败。需要独立副本时用 `importCircuit`。
