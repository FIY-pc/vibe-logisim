# TypeScript SDK

已有 `.circ`，从[按表读数与判定](simulation.md#沿用自己的表格)或[先写输入再推进时钟](simulation.md#先设置再推进)开始。运行 `node sdk/typescript/examples/rows.mjs`，第 1 步会读到 0，和示例预期 9 不符。换 `clock.mjs` 先写再走，同一个寄存器就收到了 9。

在便携版的 `resources/workbench` 目录运行。需要 Node.js 24，可用随包的 `./runtimes/node/node`，Windows PowerShell 用 `.\runtimes\node\node.exe`。源码版在仓库根目录先构建 `cargo build --locked -p vibe-circuit-sdk` 和 `npm --prefix sdk/typescript run build`。

## 先跑一条直连线

把下面的代码存为 `first.mjs`，确保没有同名 `example.circ`，运行 `node first.mjs`。

```js
import { Project, Sequence } from "./sdk/typescript/dist/node.js";

using project = await Project.new();
await using draft = await project.edit();
const main = draft.main;
const a = await main.input("A", [60, 100]);
const y = await main.output("Y", [280, 100]);
await main.connect(a, y);
const plan = Sequence.fromSteps({
  inputs: {A: 0}, steps: [{A: 1}], expected: {Y: {0: 0, 1: 1}},
});
const report = await plan.check(main);
console.log(report.trace("Y")); // [0, 1]
if (report.status === "passed") {
  await project.apply(draft);
  await project.save("example.circ");
}
```

应输出 `[ 0, 1 ]` 并保存 `example.circ`。把预期中的最后一个 1 改成 0，换个新输出文件名再跑。读数相同，但检查失败，草稿丢弃，不会写盘。

## 接着做

- [接线与编辑](structure.md) · [连接未保存的工作台](desktop.md) · [标出原处](projects.md#从文件或桌面指出一处电路)
- [保留输入表和行名交给 Python](timing.md#沿用自己的表格) · [只改预期](timing.md#改一项其余照旧) · [重放失败](timing.md#在-python-中复验再交回-node)
- [检查显示器刷新](timing.md#检查显示器的刷新条件) · [核对 RAM 写入](timing.md#按实例和地址检查-ram) · [等待应答](timing.md#按电路响应继续驱动)
- [完整指南与独立安装](projects.md) · [Node API](api.md) · [自有宿主](projects.md#调用自己的-workbench-host) · [Host API](host-api.md)
