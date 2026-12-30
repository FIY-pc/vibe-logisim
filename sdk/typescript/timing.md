# 独立仿真、时序记录和跨语言复验

[寄存器短例](simulation.md) · [入门](README.md) · [API](api.md)

在 Node 中用 `Project.open` 读文件，或用 `Client.attach` 接入已获准的工作台文档。两者的 `simulate()` 都从指定修订启动独立实验。它不会驱动窗口里的时钟、改变电路修订或自动保存。要查工作台现场的信号，可在接入的文档上调用 `await doc.signals()`。持有 Host 传输通道的应用可参阅[工作台现场控制](projects.md#实验和现场)。

想知道显示器是否接收了新坐标，见[检查显示器的刷新条件](#检查显示器的刷新条件)。想确认数据写进了哪一块芯片，见[按实例和地址检查 RAM](#按实例和地址检查-ram)。这两个示例从空白工程开始，无需准备输入文件。

先按[安装说明](README.md)准备配套的本地运行程序和 Node 包。以下反相器示例从已安装的 `@vibe-logisim/sdk/node` 导入，在同一个空目录运行，旁边放一份[反相器示例](examples/inverter.circ)。在仓库中也可直接从 `./sdk/typescript/dist/node.js` 导入。把 JavaScript 片段保存为 `.mjs` 后用 Node 24 执行。交换示例还需要 Python SDK（便携版中的 `sdk/python`）。

## 连续驱动或独立测试

```js
import assert from "node:assert/strict";
import { Project, Vectors } from "@vibe-logisim/sdk/node";

const doc = await Project.open("inverter.circ");
try {
  const sim = await doc.simulate({ initial: { A: 0 } });
  try {
    assert.equal(sim.read("Y"), 1);
    const sample = await sim.set({ A: 1 });
    assert.equal(sample.read("Y"), 0);
    assert.equal(sample.ticks, 0);
    assert.equal((await sim.reset()).read("Y"), 1);
  } finally {
    await sim.close();
  }

  const cases = new Vectors([
    { inputs: { A: 0 }, expected: { Y: 1 } },
    { inputs: { A: 1 }, expected: { Y: 0 } },
  ]);
  const report = await cases.check(doc.main);
  report.assertPassed();
  console.log(report.rows.map((row) => row.actual));
} finally {
  doc.close();
}
```

- `sim.set({ D: 6, C: 1 })` 同时改变两个输入并传播到稳定。若想先给数据再给上升沿，分别等待两次 `set`。初值在首次传播前一起写入。每次 `reset()` 恢复启动时初值，`reset({ initial: ... })` 只改这一次。
- `await sim.tick(n)` 推进内置时钟。没有内置时钟时用 `set` 驱动外部时钟引脚。`await sim.until("Ready", 1, { limit: 20 })` 从当前时刻一直检查到第 20 次推进，`untilChange(name, { limit })` 等初值第一次改变。超时抛 `WaitTimeout`，末次样本仍可读。
- `sim.sample` 和 `sim.read(name)` 同步读取已完成的稳定样本。请先等待发出的命令完成。未知位和错误位在 `sample.bits(name)` 中保留为 x 和 e，`read` 此时抛 `UNKNOWN`。未观察的名称会抛 `NOT_FOUND`。端口上出现新值后，用 [`await sim.received(screen)`](#检查显示器的刷新条件) 核对显示器最近接收的内容，用 [`await sim.memory(chip, offset, count)`](#按实例和地址检查-ram) 核对芯片中的字。
- 默认用引脚标签和按钮键名或标签绑定。也可用 `await c.simulate({ drives: { in: c.pin("A") }, observe: { out: await c.one("NOT Gate").out } })` 指定别名。入口 `c` 是电路定义，观察内部实例时从该入口经元件的 `.inside` 进入。传入空对象会关闭对应的自动绑定。
- `Vectors` 从独立初态检查每组输入。输入组合不可重复，必须覆盖全部输入，每行须指定至少一个预期输出。个别行缺少端口或位宽不符时，其他有效行仍可实测。`report.failed` 只列实测不符，未测的行看 `report.unavailable`。改图后重新执行，在旧报告上调用 `before.compare(after)`，可分别读取 `fixed`、`regressed`、`kept`、`stillFailed` 和 `incomparable`。
- 独立实验默认使用 `engine: "auto"`。启动时只检查本次电路及其引用的子电路，未引用的草稿页可以保留。支持的 2.7.1、2.15 和 2.16 电路优先使用 Rust。遇到需要原版的元件或采样时序时，完整版会尝试匹配版本的 Java 兼容引擎。安装包只附带 Logisim-ITA 2.16。若 2.15 工程需要原版引擎，请在启动 SDK 前将环境变量 `VIBE_LOGISIM_LEGACY_JAR` 设为可信的 2.15 运行文件的完整路径。同一次独立实验不会中途切换引擎。可指定 `"rust"` 或 `"compatibility"`，并查看 `sim.engine` 或报告的实际引擎。重判旧记录不会启动实验。

## 沿用自己的表格

把工位名留在表里，只传入每行的输入和预期。把[反相器](examples/inverter.circ)放在脚本旁。

```js
import assert from "node:assert/strict";
import { Project, Sequence } from "@vibe-logisim/sdk/node";

const rows = [["start", 0, 1], ["hold", 0, 0], ["end", 1, 0]];
const plan = Sequence.fromRows(rows.map(([, a, y]) => [{ A: a }, { Y: y }]));
let data;
{
  using doc = await Project.open("inverter.circ");
  data = await plan.run(doc.main);
}
for (const step of data.byStep()) {
  console.log(rows[step.tick][0], step.read("Y"));
}
const report = data.check(plan);
assert.equal(report.byStep()[1].check("Y").status, "failed");
assert.equal(report.record, data);
```

只需读数时，用 `Sequence.fromRows([{ A: 0 }, { A: 1 }], { observe: ["Y"] })`，执行到 `run` 即可。只需判定时直接用 `await plan.check(doc.main)`。同一份读数还能用 `data.check(other)` 核对另一套预期。

每行给出相同的完整输入列。第 0 行设初值，后续各行先推进一次内置时钟（如有），再同时施加变化的输入。重复行仍占一步。独立运行支持 1–2049 行，行间保留状态。单行只读初态。交给工作台的时序计划至少需要两行。要分批赋值用 `fromSteps`，每行独立上电用 `Vectors`。

`byStep()` 按本次计划返回全部步骤，包括不判分或未测到的步骤。用 `step.tick` 找本次的行，`step.inputs` 是计划输入。判定后 `step.checks` 只列这一步要求的项，`step.check(target)` 查具体判定。缺少该项会抛 `NOT_FOUND`，有预期但未测到的项状态为 `unreached`。先看 `report.completed` 再统计。用 `step.bits(target)` 保留未知位和错误位。

### 把计划放进自己的文件

如果收到的是表格，按上面的方法读取即可。若能自定格式，可将计划和工位名一起存进 JSON 文件。Python 和 Node 都能读取这个文件。名字按这份计划的顺序排列，换序时一起更新。

```js
import { writeFile } from "node:fs/promises";

const packet = { test: plan.toJSON(), names: rows.map(r => r[0]) };
await writeFile("job.json", JSON.stringify(packet));
```

接手时只将 `test` 交给 SDK。

```js
import { readFile } from "node:fs/promises";
import { Project, Sequence } from "@vibe-logisim/sdk/node";

const job = JSON.parse(await readFile("job.json", "utf8"));
using doc = await Project.open("inverter.circ");
const report = await new Sequence(job.test).check(doc.main);
if (!report.completed) throw new Error(report.error);
const steps = report.byStep();
if (steps.length !== job.names.length) throw new Error("工位数量不符");
for (const step of steps) {
  console.log(job.names[step.tick], step.check("Y").status);
}
```

## 关掉工程后，再换一套要求

### 改一项，其余照旧

第 0 步的预期也有误。更正第 1 步时，这个错误应当还在。

```js
import assert from "node:assert/strict";
import { Project, Sequence } from "@vibe-logisim/sdk/node";

const plan = Sequence.fromSteps({
  inputs: { A: 0 }, steps: [{ A: 1 }], expected: { Y: { 0: 0, 1: 1 } },
});
const doc = await Project.open("inverter.circ");
const report = await plan.check(doc.main);
doc.close();
const revised = report.withExpected("Y", { 1: 0 });
assert.deepEqual([revised.passed, revised.total], [1, 2]);
assert.equal(revised.record, report.record);
assert.equal(report.compare(revised).incomparable[0].reason, "EXPECTATION");
```

如果只关心第 1 步，用 `const data = report.record` 和 `data.check(data.sequence.withExpected("Y", {1: 0}))`，这次只查一项。原报告不变。测量未完成时没有可复用的记录，直接改报告会抛出 `UNAVAILABLE`。

`revised.sequence` 包含这份判定用到的输入和全部要求。用 `await revised.sequence.save("plan.json")` 交给 Python 的 `Sequence.load("plan.json")`，可以对新电路重测。单独的 `revised.toJSON()` 不导出输入过程。

### 接收方如何查出哪些预期变了

如果发件人已经选好了要复核的项，可[随计划附上](#把计划放进自己的文件)对应的步号和观察目标。若接收者要自行比较两版，把 `report.sequence` 和 `revised.sequence` 分别存成 `before.json` 和 `after.json`。接收端只测一次，在同一份读数上比两份表。

```js
import { Project, Sequence } from "@vibe-logisim/sdk/node";

using doc = await Project.open("inverter.circ");
const plan = await Sequence.load("after.json");
const current = await plan.check(doc.main);
if (!current.completed) throw new Error(current.error);
const previous = current.record.check(await Sequence.load("before.json"));
const changes = previous.compare(current).incomparable;
const edited = changes.filter(item => item.reason === "EXPECTATION");
console.log(current.passed, current.total);
console.log(edited.filter(item => item.after.status === "passed").length, edited.length);
```

这里仅改同一组输入下已有项的预期。新添或删除的项另计。即便改完预期后通过，也不能据此说电路修好了。

### 换整套判法

下面故意写错一个预期，以便下一节在 Python 中复验。用例和失败记录默认只创建新文件。重跑时可换目录，或对生成的用例显式传 `{ overwrite: true }`。

```js
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { Project, Sequence, CircuitTest } from "@vibe-logisim/sdk/node";

const plan = Sequence.fromSteps({
  inputs: { A: 0 },
  steps: [{ A: 1 }, { A: 0 }],
  observe: ["Y"],
});
const doc = await Project.open("inverter.circ");
let record;
try {
  record = await plan.run(doc.main, { actions: true });
} finally {
  doc.close();
}
assert.deepEqual(record.trace("Y"), [1, 0, 1]);
assert.deepEqual(
  record.samples.map((s) => s.ticks),
  [0, 0, 0],
);
for (const e of record.actions()) {
  console.log(
    e.drive.tick,
    e.drive.index,
    e.before.read("Y"),
    e.after.read("Y"),
  );
}

const correct = plan.withReference(function* (steps) {
  for (const step of steps) yield { Y: 1 - step.inputs.A };
});
assert.equal(record.check(correct).status, "passed");
const wrong = correct.withExpected("Y", { 1: 1 });
const failed = record.check(wrong);
assert.equal(failed.status, "failed");
await correct.save("full.json");
await CircuitTest.fromFailure(failed).save("recheck.json");
await writeFile("failure.json", failed.failed[0].failure().toJson(), {
  flag: "wx",
});
```

`plan.run(c)` 忽略预期，`await plan.check(c)` 重新测量并判定。检查完成后，用 `report.record` 复用读数，每次 `record.check(other)` 可以缩短到相同输入前缀、选择已观察目标的子集或更改预期。初值和每个输入批次的顺序与边界都必须匹配。预期超出位宽时，单次检查返回 `incomplete` 和 `WIDTH`，离线重判抛出 `WIDTH`。只观察、不写预期时为 `unchecked`。

### 区分动作与步末

第 0 步先处理 `atZero`，从第 1 步开始，每步先推进一次内置时钟，再按顺序施加各批输入，最后采一次稳定值。没有内置时钟时，计划步号仍然增加。每步同一输入只能改一次。`steps: [[{ C: 1 }, { D: 9 }, { Reset: 1 }]]` 表示同一步写入、换数据、清零。步末读到 0，仍可能在写入时锁存过 6。

- `plan.actions()` 只列计划中的外部动作。查沿前数据可用 `drive.rising("C")` 和 `drive.before.D`。同批改变 D 和 C 时，沿前数据无法单独证明实际锁存值。
- 开启 `actions: true` 后，`record.actions()` 包含动作前后实测值，内置时钟推进的 `drive.index` 为 0，外部批次从 1 开始。没有开启时，记录只保留步末。`record.trace("Q", { bits: true })` 保留原始位串。观察输出驱动端可写 `{ driver: "Q" }`，观察具体位置可写 `{ component: reg.id, port: 0 }`。
- `withReference` 用输入从头计算全部预期。续写可用 `old.replaceAfter(0, { steps: [{ A: 1 }], reference: model })`，保留第 0 步全部输入和原有预期。参考函数从第 0 步恢复状态，只给新步骤写入答案。保存的 JSON 只有数据。
- 独立 `Sequence` 支持 0–2048 步，工作台本地时序计划限 1–2048 步、1–128 个目标、4096 次输入变化，含第 0 步至多 8192 个采样值。工作台用例要求每个目标有预期，受邀连接和审阅建议的用例更短。直接展示最多 128 步、12 个端口、512 个采样值、64 次输入变化和 64 个预期。随建议提交时限 4 个端口、16 次输入变化和 16 个预期。

## 在 Python 中复验，再交回 Node

`full.json` 保存完整要求。`recheck.json` 只保留首次失败所需的刺激和检查，带电路名称，可以重新解析新版。`failure.json` 记录原工程身份、修订、依赖、引擎、端口和有序输入。复验它要打开原路径上的同一版本。以下代码接着上例运行。

```python
from pathlib import Path
from vibelogisim import Project, Sequence, CircuitTest, Failure

failure = Failure.from_json(Path("failure.json").read_text(encoding="utf-8"))
with Project.open("inverter.circ") as p:
    assert failure.replay(p, limit=0).read(failure.signal) == 0
    failed = CircuitTest.load("recheck.json").check(p)
    assert failed.status == "failed"
    case = Sequence.load("full.json").append({"A": 1}, expected={"Y": 0})
    assert case.check(p.main).status == "passed"
    CircuitTest(p.main.name, case).save("return.json")
    Path("py-failure.json").write_text(failed.failed[0].failure().to_json(), encoding="utf-8")
```

```js
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Project, CircuitTest, Failure } from "@vibe-logisim/sdk/node";

const doc = await Project.open("inverter.circ");
try {
  const returned = await CircuitTest.load("return.json");
  assert.equal((await returned.check(doc)).status, "passed");
  const f = Failure.fromJson(await readFile("py-failure.json", "utf8"));
  assert.equal((await f.replay(doc, { limit: 0 })).read(f.signal), 0);
} finally {
  doc.close();
}
```

这里 `limit: 0` 仍可重放外部输入，因为没有推进内置时钟。要从某一采样点分支实验，可用 `await sample.fork(doc, { limit })` 按原输入重放，核对所有观测后取得独立运行。使用完毕请关闭该运行。

## 按电路响应继续驱动

每个动作先让电路稳定。所有响应函数读取同一份动作结果，各自返回保留输入的赋值，随后合并为一批写入。观察函数能看到写回后的稳定状态。下面用复位触发一次外部响应。

```js
import assert from "node:assert/strict";
import { Project } from "@vibe-logisim/sdk/node";

const doc = await Project.open("inverter.circ");
try {
  const sim = await doc.simulate({ initial: { A: 0 } });
  try {
    sim.respond((e) => (e.restarted ? { A: 1 } : {}), { drives: "A" });
    sim.watch((e) => {
      assert.equal(e.after.read("Y"), 1);
      assert.equal(e.settled.read("Y"), 0);
    });
    await sim.reset();
  } finally {
    await sim.close();
  }
} finally {
  doc.close();
}
```

有内置时钟并已观察相关信号时，`await sim.nextEdge("clk", { limit: 8 })` 等待下一个上升沿。`await sim.nextEvent({ limit: 20, conditions: { receive: e => e.accepted("clk", "Valid", "Ready") } })` 检查沿前的握手条件。也可传 `steps`，其中一个对象表示一次输入批次，`null` 表示一次时钟推进。所有命中名称保存在 `event.matches`。

响应函数内 `e.settled` 是 `null`。写回完成后，观察函数和停点条件中的 `e.settled` 才是最终样本。响应函数只能比较 `before` → `after`。观察函数和停点条件还检查 `after` → `settled`，一次动作内可能先上升又下降。`accepted` 要求使能信号在上升沿前已经为高。独立时钟随动作上升时检查 `before`，响应写回使时钟上升时检查 `after`。复位不计边沿。

这只检查协议。若时钟与数据同时改变，或有内部派生时钟、传播中的短脉冲，要另查接收端。仅凭相邻稳态无法证明内部实际采到了哪个值。

响应程序独占声明的输入，回调内不能再次控制当前运行。响应中断后应关闭并重新开始。失败记录可复验实际写入的输入，无法恢复外部程序的私有状态，因此有响应程序的样本不能分叉。

## 检查显示器的刷新条件

[外设示例](examples/peripherals.mjs) 放置按钮、鼠标和显示器，画出坐标和可变色的圆点。它分别保存、重开实时刷新与按标记变化刷新两份电路，再对两份电路施加相同的输入。每一步都检查 Mark、X、Y 的端口值和接收值。

在装好 SDK 的项目目录用 Node 24 和配套运行程序执行。仓库开发时先构建，再将命令中的 `node_modules/@vibe-logisim/sdk` 换成 `sdk/typescript`。任选一条，第一条只用临时目录，第二条保留实时版，第三条保留条件版。请使用新文件名。

```sh
node node_modules/@vibe-logisim/sdk/examples/peripherals.mjs
node node_modules/@vibe-logisim/sdk/examples/peripherals.mjs pad.circ
node node_modules/@vibe-logisim/sdk/examples/peripherals.mjs --on-change mark.circ
```

| 操作 | Mark | 端口 X | 实时接收 X | 仅 Mark 变化时接收 X |
| --- | ---: | ---: | ---: | ---: |
| 移动鼠标 | 0 | 100 | 100 | 0 |
| 按下并移动 | 1 | 300 | 300 | 300 |
| 保持按下并移动 | 1 | 310 | 310 | 300 |
| 原地松开 | 0 | 310 | 310 | 310 |

两份电路从 Mark、X、Y 全为 0 开始。第三步，端口都已经是 310，条件版的 `update: { onChange: "Mark" }` 仍保留上次接收的 300。第四步 X 没动，Mark 从 1 变成 0，条件版也收到了 310。只查端口会漏掉刷新条件写错的问题。

以下片段重开第三条命令保存的文件，单独检验保持按下时的读数。

```js
import assert from "node:assert/strict";
import { Project } from "@vibe-logisim/sdk/node";

using project = await Project.open("mark.circ");
const { buttons: [button], mice: [mouse], displays: [screen] } = project.main.peripherals;
await using sim = await project.simulate({
  drives: { press: button, left: await mouse.x, top: await mouse.y },
  observe: await screen.signals,
});
await sim.set({ press: 1, left: 300, top: 71 });
await sim.set({ left: 310 });
assert.equal(sim.read("X"), 310);
assert.deepEqual(await sim.received(screen), {
  Mark: "1", X: "100101100", Y: "01000111",
});
```

`read` 返回观察端口的整数，`received` 给出最近接收的输入位串。九位的 `100101100` 是 300。若前后接收内容完全相同，仅凭读数无法判断刷新次数。图层表达式、颜色和最终像素需要另看画面。

## 改已有屏幕为实时刷新

用同一份 `mark.circ`。只改[显示器的刷新规则](api.md#displayedit)，保留输入和图层，另存到新文件。

```js
import { Project } from "@vibe-logisim/sdk/node";

using project = await Project.open("mark.circ");
await using draft = await project.edit();
const [screen] = draft.main.peripherals.displays;
await screen.edit(drawing => { drawing.update = "live"; });
await project.apply(draft);
await project.save("live.circ");
```

将上一段实验的输入文件换成 `live.circ`。保持按下移动鼠标后，接收的 X 应该是 310（九位的 `100110110`）。要恢复原规则，赋值为 `{ onChange: "Mark" }`，Mark 从 1 变回 0 也会触发接收。

## 按实例和地址检查 RAM

[RAM 示例](examples/ram.mjs) 把 `Cell` 放置两次，给实例标上 A、B。两块 RAM 共用一个时钟，地址端固定为 3，数据输入固定为 `0xA5`，各由自己的按钮控制写入。仅看数据端，两块 RAM 始终相同。要验证写入是否只发生在指定实例上，用 `sim.memory` 读取芯片内部的字。

在装好 SDK 的项目目录执行 `node node_modules/@vibe-logisim/sdk/examples/ram.mjs ram.circ`，省略新文件名时只用临时目录。接线需要解析原版 RAM 的端口，请使用完整版或匹配的兼容包。程序保存接线，重开后才启动实验，写入的数据只在本次实验中有效。

```js
import assert from "node:assert/strict";
import { Project } from "@vibe-logisim/sdk/node";

using project = await Project.open("ram.circ");
const a = project.main.one("Cell", { label: "A" }).inside;
const b = project.main.one("Cell", { label: "B" }).inside;
const drives = { A: a.one("Button"), B: b.one("Button") };
await using sim = await project.simulate({ drives });
await sim.set({ A: 1, B: 0 });
await sim.tick();
assert.deepEqual(await sim.memory(a.one("RAM"), 2, 3), [0, 165, 0]);
assert.deepEqual(await sim.memory(b.one("RAM"), 2, 3), [0, 0, 0]);
```

从仿真入口 `project.main` 找到放置处，再经 `.inside` 进入。直接从 `project.circuit("Cell")` 查询只能得到共享定义，无法指定运行中的 A 或 B。这里按字读取地址 2、3、4，顺带检查两侧相邻地址。完整示例还在第一个上升沿前检查两处全零，再换 B 按下，推进到下个上升沿。此时 B 的地址 3 也应为 165，A 保持 165。

## 读取设备和分别驱动同名实例

从运行入口沿实例选取元件。假设两个单元各有一枚按钮、一块 RAM 和一台显示器，时钟已经接好。

```ts
const [left, right] = doc.main.find("Cell").map(part => part.inside);
const drives = { L: left.one("Button"), R: right.one("Button") };
await using sim = await doc.simulate({ drives });
await sim.set({ L: 1, R: 0 });
const at = await sim.tick();
const words = await sim.memory(left.one("RAM"), 3, 2);
const screen = await sim.received(left.peripherals.displays[0]);
```

- 按钮可与入口输入脚一起驱动。子电路的输入脚由父电路驱动。只有入口输入脚接受 `initial`。
- `memory(component, offset = 0, count = 1)` 按字读取 RAM 或 ROM。返回无符号整数数组，每次 1 到 128 个字，越界整次失败。
- `received(display)` 返回按输入名索引的位串，刷新信号不变时仍为上次接收的内容。无有效触发时整个结果为 `null`，单个输入未接线时该项为 `null`，全零位串表示收到了零。
- `await sim.matrix(component)` 读取无余辉列输入点阵，按上下顺序返回各行位串，左列在前。`await sim.registers(component)` 按编号返回位串，仅支持 Rust 引擎已识别的寄存器堆。未知和错误位保留为 `x` 和 `e`。不支持的设备或布局报告 `UNSUPPORTED_DEVICE`。
- 设备值来自这次独立实验刚完成的稳定状态。读取不会推进时钟或修改工程。请在下一次操作前留存所需值，普通样本只保存已绑定端口。带实例按钮的反例使用第 3 版 JSON，包含完整放置路径。

## 把同一拍的三次读数交给另一个程序

把 [register.circ](examples/register.circ) 放在工作目录。两段脚本可独立运行，发送端和接收端都能换用 Python 版 evidence.md 中同名小节的对应程序。

```js
import { Capture, Project } from "@vibe-logisim/sdk/node";

using doc = await Project.open("register.circ");
await using sim = await doc.simulate({ initial: { D: 0, Enable: 1, Reset: 0 } });
await sim.set({ D: 9 });
const written = await sim.tick();
const held = await sim.set({ Reset: 1 });
const released = await sim.set({ Reset: 0 });
await new Capture([written, held, released], { signals: ["Q"] }).save("readings.json");
```

可先离线读回。三次都在 T1，输入批号分别为 1、2、3。打开原工程可一次复验每个位置的全部已存位串。

```js
import assert from "node:assert/strict";
import { Capture, Project } from "@vibe-logisim/sdk/node";

const data = await Capture.load("readings.json");
for (const point of data.samples) {
  console.log(point.ticks, point.source.batch, point.read("Q"));
}
using doc = await Project.open("register.circ");
const again = await data.replay(doc, { limit: 1, maxBatches: 3 });
assert.deepEqual(again.samples.map(s => s.read("Q")), [9, 0, 0]);
```

需要查看原端口和接线时，接着执行下面的代码。这个示例的端口查询需要兼容运行时，前面的引脚复验可以单用 Rust 完成。

```js
assert.equal((await data.samples[0].port(doc, "Q")).component.label, "Q");
```

- 可挑任意顺序和重复位置，或只保留 `new Capture([sim.sample])`。默认保留全部已测别名。`signals` 只缩减观察目标，输入绑定、初值及相关输入历史仍会写入。分享前检查内容。已有文件默认受保护。
- 自定表格中可嵌入 `data.toJSON()`，用 `Capture.fromJSON(value)` 读入。JSON 文本用 `toJson()` 和 `fromJson(text)`。行名、配对及要求留在自己的程序中。
- 同一次运行、同一次重启后的样本共用输入历史，每组的信号绑定应一致。每组只重放一次原图，预算按各组到最后选点的 tick 和输入批次数求和。返回新样本，顺序与选择一致。外部响应按原输入重放，不能恢复响应程序。
- 如果实验要求特定初值、固定取样次数或同一轮内配对，在自己的程序中检查 `source.initial`、样本数量和每份样本的 `source.run` 与 `source.epoch`。两次独立实验也能各自复现。
- 要验证新版，重新执行原实验或[按表测试](simulation.md)。只需交出一处具体偏差时，可用 `sample.failure(name, expected)`。

## 从选出的位查回接线

接在上面的接收程序后。第一份读数 Q 为 `1001`。取出的两个 1 在哪根线上？先拿带位号的读数，用普通序列操作切片或拼接。需要查线时再用 `resolve` 取得原图上的 [Bit](api.md#bit)。

```js
const word = data.samples[0];
const parts = word.selectBits("Q", [3, 0, 3]);
const [first, second] = parts.slice(1);
assert.deepEqual([first.value, second.value], ["1", "1"]);
assert.deepEqual([first.index, second.index], [0, 3]);
const bit = await second.resolve(doc);
assert.equal(bit.index, 3);
assert.ok((await bit.contacts).some(b => b.port.component.kind === "Register"));
```

`word.bit("Q", 0)` 取最低位，即 `word.bits("Q")` 的最右一位。`word.selectBits("Q")` 从最低位到最高位排列，给定位号时保留你的次序和重复项。比较原始字符用 `.value`，包括 `x` 和 `e`。每一项的 `.index` 始终是原信号中的位号。

跨程序传递时用 Capture 保存样本，另存每个选位对应的样本序号、`.signal` 和 `.index`。读回后用 `data.samples[i].bit(name, index)` 还原。实际接线可以解释读数，预期的位序由实验要求给出。
