# 连续仿真时，先写输入还是先走时钟？

同一个[上升沿寄存器](examples/register.circ)，第 1 次推进时可以读到 0，也可以读到 9。两段程序各自从上电开始。若表中每行都需独立上电，用 [Vectors](timing.md#连续驱动或独立测试)。

在便携版 `resources/workbench` 或[构建后](README.md)的仓库根目录用 Node.js 24 运行。可用随包的 `./runtimes/node/node`，Windows PowerShell 用 `.\runtimes\node\node.exe`。示例在包内按包名导入。要把脚本和图复制到当前目录，改用[直连线示例](README.md#先跑一条直连线)的 `./sdk/typescript/dist/node.js`。

```sh
node sdk/typescript/examples/rows.mjs
node sdk/typescript/examples/clock.mjs
```

## 沿用自己的表格

[rows.mjs](examples/rows.mjs) 每行给齐输入，可附预期。第 0 行设初值，之后每行先推进内置时钟一个 tick（如有），再一起改变输入，最后取样。一个 tick 未必是完整周期。重复行也占一步。外部时钟引脚和其他输入一起写。

```js
// Tick before writing D. Compare clock.mjs in ../simulation.md.
import { join } from "node:path";
import { Project, Sequence } from "@vibe-logisim/sdk/node";

const first = { D: 0, Enable: 1, Reset: 0 };
const next = { ...first, D: 9 };
const plan = Sequence.fromRows([first, [next, { Q: 9 }]], { observe: ["Q"] });
using doc = await Project.open(join(import.meta.dirname, "register.circ"));
const report = await plan.check(doc.main);
if (!report.completed) throw Error(report.error ?? "Incomplete simulation");
for (const step of report.byStep()) {
  const status = step.checks.length ? step.check("Q").status : "-";
  console.log(step.tick, step.read("Q"), status);
}
```

```text
0 0 -
1 0 failed
```

三列是步号、Q 和判定。第 0 步只观察，`checks` 为空。第 1 步故意预期 9，但上升沿到来时 D 仍是 0。`completed` 表示测量完成。有多个目标时，逐项读 `step.checks` 中的 `status`（`passed`、`failed` 或 `unreached`）。用 `step.bits("Q")` 保留未知位。

把 `plan.toJSON()` 存入 JSON，取出后用 `new Sequence(data)` 还原计划，再对打开的电路执行 `check`。只更正预期时，`report.withExpected("Q", {1: 0})` 复用本次读数。

## 先设置，再推进

[clock.mjs](examples/clock.mjs) 用 `simulate` 自行决定顺序。工程可以同步释放，仿真要等异步释放完成。

```js
// Write D before ticking. Compare rows.mjs in ../simulation.md.
import { join } from "node:path";
import { Project } from "@vibe-logisim/sdk/node";

const initial = { D: 0, Enable: 1, Reset: 0 };
using doc = await Project.open(join(import.meta.dirname, "register.circ"));
await using sim = await doc.simulate({ initial });
await sim.set({ D: 9 });
await sim.tick(1);
console.log(sim.ticks, sim.read("Q"));
await sim.set({ Reset: 1 });
console.log(sim.ticks, sim.read("Q"));
await sim.set({ Reset: 0 });
console.log(sim.ticks, sim.read("Q"));
```

```text
1 9
1 0
1 0
```

两列是内置时钟推进次数和 Q。上升沿先收下 9，拉高复位后读到 0，释放后仍为 0。若复位只遮住输出，释放后就会重新读到 9。三次读数在同一拍，首尾输入也相同，按采样顺序保留每一次。

## 接着做

- [从选出的位查回接线](timing.md#从选出的位查回接线)
- [保存多次读数、定位与复验](timing.md#把同一拍的三次读数交给另一个程序)
- [保留行名，把计划放进自己的 JSON](timing.md#沿用自己的表格) · [改一项，其余照旧](timing.md#改一项其余照旧)
- [区分动作与步末](timing.md#区分动作与步末) · [等待应答](timing.md#按电路响应继续驱动) · [检查显示器的刷新条件](timing.md#检查显示器的刷新条件) · [按实例和地址检查 RAM](timing.md#按实例和地址检查-ram)
- [独立安装](projects.md) · [完整时序指南](timing.md) · [Node API](api.md) · [入门](README.md)
