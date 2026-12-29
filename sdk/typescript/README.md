# Vibe Logisim TypeScript / Node.js SDK

用 TypeScript 或 Node.js 24 构造、修改和验证 `.circ` 电路，或连接当前打开的桌面工作台提交可撤销修改。

## 先跑一条直连线

在 Windows 或 Linux 便携版的 `resources/workbench` 目录下保存 `first.mjs`，使用随包内置的 Node.js 24 运行：

```sh
./runtimes/node/node first.mjs        # Linux
.\runtimes\node\node.exe first.mjs    # Windows PowerShell
```

> 从源码运行时，先在仓库根目录执行 `cargo build --locked -p vibe-circuit-sdk` 和 `npm --prefix sdk/typescript run build`。

```js
import { Project, Sequence } from "./sdk/typescript/dist/node.js";

using project = await Project.new();
await using draft = await project.edit();
const main = draft.main;
const a = await main.input("A", [60, 100]);
const y = await main.output("Y", [280, 100]);
await main.connect(a, y);

const plan = Sequence.fromSteps({
  inputs: { A: 0 },
  steps: [{ A: 1 }],
  expected: { Y: {0: 0, 1: 1} },
});
const report = await plan.check(main);
console.log(report.trace("Y")); // [0, 1]

if (report.status === "passed") {
  await project.apply(draft);
  await project.save("example.circ");
}
```

运行后会输出 `[ 0, 1 ]` 并保存 `example.circ`；校验失败时草稿自动丢弃，不会写盘。也可以直接运行 `node sdk/typescript/examples/rows.mjs` 体验表格时序验证。

## 延伸阅读

- **搭图与修改**：[接线与结构编辑](structure.md) · [连接已打开的工作台](desktop.md) · [标出原处](projects.md#从文件或桌面指出一处电路)
- **仿真与验证**：[按表读数与仿真](simulation.md) · [等待应答与 RAM 读写](timing.md#按电路响应继续驱动) · [局部复判与跨语言重放](timing.md#改一项其余照旧)
- **外设调试**：[检查自定义面板刷新](timing.md#检查显示器的刷新条件)
- **参考文档**：[Node API](api.md) · [Host API](host-api.md) · [完整指南与独立安装](projects.md)
