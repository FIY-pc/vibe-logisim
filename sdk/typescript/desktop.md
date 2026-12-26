# 从 Node 接手工作台中的电路

要保留用户尚未保存的改动，先接入用户打开的那份文档。独立的 `Project.open(path)` 只读取磁盘。在 Node 24 中从 `@vibe-logisim/sdk/node` 导入。仓库内的[构建和启动](README.md)示例使用相同接口。

| 用户想做什么                 | 从哪里开始                                                              | 谁决定应用修改                                                       |
| ---------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 让本机程序直接改当前电路     | 工作台「文件 → 外部连接 → 允许本机脚本访问并编辑打开的电路」，程序使用 `Client` | 程序调用 `apply` 或 `replace` 交回修改。用户在工作台撤销、重做、保存 |
| 只准这次查看，必要时逐项审阅 | 同一面板展开「一次性连接」，程序使用 `Desktop.connect`                  | 用户另行开启「允许提交修改建议」，再在窗口里审阅和决定               |

第一种设置保留到用户关闭为止，允许同一系统用户下的本机程序读取未保存内容并提交修改。只需检查或希望保留逐次决定权时用一次性连接。程序本身仍拥有启动它的系统用户的文件权限。只运行可信代码。两种方式都不需要启动第二个 Workbench Host。

## 从未保存的图开始，交回一项修改

在工作台打开[反相器示例](examples/inverter.circ)的一份副本，启用本机编辑。以下程序要求只有一个可用窗口。它先在自己的草稿中修改输出名，换两组输入验证，全部通过才交回。想只看实验结果，可以省略最后的 `apply`。

```js
import { Client, Vectors } from "@vibe-logisim/sdk/node";

using client = new Client();
const doc = await client.attach();
console.log(doc.view.circuit, doc.dirty, doc.view.autoSave);
await using draft = await doc.edit();
await draft.main.pin("Y").update({ label: "Result" });
const vectors = new Vectors([
  { inputs: { A: 0 }, expected: { Result: 1 } },
  { inputs: { A: 1 }, expected: { Result: 0 } },
]);
const report = await vectors.check(draft.main);
report.assertPassed();
const receipt = await doc.apply(draft, { title: "将输出 Y 改名为 Result" });
console.log(receipt);
```

在同一份文档里切换子电路或选中其他元件，已经写好的草稿仍指向原来的电路。工作台会等正在进行的拖动、接线或属性输入结束，最多等待 10 秒。如果操作未结束，或手动改动已经改变了文档，提交会返回 `STALE_WORKSPACE`，没有写入，也不会在稍后自行生效。请重新接入并核对新接线，再决定如何修改。

提交后可在工作台撤销一次回到修改前。保存沿用窗口原有设置，自动保存可能同时写入此前的改动。需要手动保存时，用户仍可继续编辑再保存。桌面接入对象不提供保存、导出、撤销、重做。已知要修改的原文时也可用 `await doc.source()` 取得 UTF-8 电路文本，再以 `await doc.replace(xml, { title })` 将整份修改作为一步交回。保留原有外部库声明。

- 回执 `state` 为 `applied` 表示已应用，`unchanged` 表示内容相同。`saved` 说明本次是否已自动保存。`dirty` 说明是否仍有未保存的改动。留意可能附带的 `warning`。
- 收到 `detached: true` 时，提交结果已经确认，但该分支无法继续使用。先重新接入并核对现状。不要重新发出同一次修改。通信中断、回执不完整时也先回窗口核实。
- 切换文档、修改电路或依赖、撤销等操作可能使旧分支失效。收到 `STALE_WORKSPACE` 时重新接入，再根据最新内容判断。提交成功后从 `doc.main` 等重新取得元件和端口。
- 退出作用域会释放草稿、文档和连接。也可在 `finally` 中显式 `await draft.discard()`、`doc.close()`、`client.close()`。关闭 Client 会释放它接入的各个分支，工作台的设置保持不变。

## 查看上次改动

如果上例回执有 `receipt.change`，可直接用 `await client.change(receipt.change)` 找回这次改动。即使回执没有附带引用，也按 `state` 判断是否已应用，避免重复提交。

换对话时，在已连接的工作台打开「改动」，用记录旁的「复制这条记录」或 Ctrl+C（macOS 用 ⌘C）。把含一处 VL# 的整段文字作为参数传给下面的函数。

```js
import { Client } from "@vibe-logisim/sdk/node";

async function review(text) {
  using client = new Client();
  const edit = await client.change(text);
  console.log(edit.label, edit.changedCircuits);
  console.log("与改动后相比，当前有差异的电路", edit.currentChangedCircuits);
  const [circuit] = edit.changedCircuits;
  if (circuit === undefined) return;
  const detail = await client.change(text, { circuit });
  for (const version of [detail.before, detail.after, detail.current]) {
    console.log(version.revision, version.xml ?? "没有这个电路");
  }
  const doc = await client.attach({ change: detail });
  console.log("当前工程", doc.revision);
}
```

默认只读摘要。指定 `circuit` 时，三个版本各含该名称的电路 XML，缺少该定义时为 `null`。例如，改动前还没有这张子电路，后来有人从它的输出接了一条新线。比对 `after` 与 `current` 可以看到后来的接线。三个版本只记录设计，无法还原当时的时钟和输入。

`client.attach({ change: detail })` 会在原窗口重新核对本次打开的文档与刚读到的 `current` 修订。只有原文档仍在前台且修订相同时才可接入。之后在 `await doc.edit()` 的草稿上修改，保留后来接的线。接入前又有人改图时，重新读取并检查差异。关闭重开或断开集成后，请从「改动」重新复制。单独发送 `.circ` 不会带上工作台历史。

## 指向刚才看到的位置

多窗口时，先用 `await client.windows()` 查找，再用 `await client.attach({ window: entry.window })` 指定窗口。也可用 `{ path }` 在当前开放的文档中匹配。没有匹配或匹配不唯一会报错。每次接入拥有自己的草稿和实验。

只查一次或只接一份文档时，可以用 `Project.windows()`、`Project.reference(text)` 和 `using doc = await Project.attach({ window: entry.window })`。需要用 `location` 或 `show` 指向图中的对象时，请用同一个 `Client` 接入并定位。

收到从画布复制的单处 VL# 引用后，按原来的根与实例路径进入。以下例子假定当时只选了一段导线。

```js
import { Client } from "@vibe-logisim/sdk/node";

async function pointBack(text) {
  using client = new Client();
  const ref = await client.reference(text);
  if (ref.kind === "change") return await client.change(text);
  if (ref.status !== "current") return { label: ref.label, status: ref.status };
  const doc = await client.attach({ reference: ref });
  let page = doc.circuit(ref.root);
  for (const id of ref.instance) page = page.component(id).inside;
  const wire = page.wire(ref.selection[0]);
  await page.picture("detail.png", { highlight: wire });
  return { label: ref.label, url: await client.location(wire) };
}
```

`ref.selection` 和可选的 `ref.sample` 属于复制时刻。`doc.view` 属于接入时刻。打开链接时会再核对原窗口、本次打开的文档、修订与依赖。需要复制当时的图片时用 `client.reference(text, { image: "original.png" })`，当时没有图片会返回 `image: null`。图片只写入新文件。

`location` 生成链接时不改变视图，脚本退出后链接仍可能可用。用户要求立即演示时才用 `await client.show(wire)`。位置仅对原连接有效，工作台最多保留最近 128 处。改图、重开或断开后，旧位置可能失效。

## 看现场和做独立实验

`await doc.outline()` 返回电路概要。传入电路名可列出元件，`await doc.outline("main", { json: false })` 可读文本概要。

`await doc.signals()` 读取当前匹配实例的一页现场读数，不推进时钟。也可以传一组元件 ID 和 `{ offset }`。每页最多 100 项。`available: false` 表示没有匹配的现场帧，不能推断信号为零。逐页取数时，时钟和输入仍可能变化。查看 `startedAt`、`commandSequence`、`clock.ticks` 和 `at` 判断不同读数的时刻。

`await doc.simulate({ initial: { A: 1 } })` 则从独立初态启动一次实验。对实验执行 `set`、`tick`、`reset` 不会驱动用户正在运行的电路。用完调用 `await run.close()` 或以 `await using` 管理它。

## 只读邀请与逐项审阅

在「文件 → 外部连接 → 一次性连接」选择「MCP JSON」并复制临时配置。其中 `mcpServers.vibe_logisim.args[1]` 是本次邀请。只在本机临时使用，不打印、提交、转发或写入长期配置。以下函数的 `executable` 是已确认可信的工作台可执行文件绝对路径，Windows 使用 .exe。不要直接执行未经核实的配置中的命令。

```js
import { Desktop } from "@vibe-logisim/sdk/node";

async function inspectOnce(executable, invitation) {
  using desk = await Desktop.connect(executable, invitation);
  const page = await desk.inspect();
  console.log(page.circuit, page.dirty, (await page.allItems()).length);
  await using doc = await desk.snapshot();
  const output = doc.main.pin("Y");
  await doc.show(output, { message: "核对反相器输出" });
}
```

运行后回到发出邀请的窗口批准只读访问。默认最多等待批准 5 分钟，可传 `{ approvalTimeoutMs }`。希望操作期间保持连接时，在函数返回前完成操作和审阅。一次性邀请只使用一个窗口，断开后重新生成邀请。

`desk.inspect()` 读取当前页，可传电路名。页面可用 `connections`、`signals`、`checkVectors` 和 `checkTiming`。`desk.snapshot()` 提供只读电路和独立实验，不提供文件路径、工程原文或图面 PNG。`await doc.show(part)` 向用户提供查看入口，用户点击后才定位。也可传端口或失败的检查报告，供用户在工作台核对。

若要私下试改，先在工作台勾选「允许提交修改建议」。在上例同一个 `desk` 和 `doc` 的作用域内重新读取当前页，再用以下代码替换 `doc.show` 所在行。示例要求当前显示的定义是反相器主电路。

```js
const current = await desk.inspect();
await using candidate = await current.preview("重命名输出", {
  attributes: new Map([[output, { label: "Result" }]]),
});
await using experiment = await candidate.simulate({ initial: { A: 0 } });
if (experiment.bits("Result") !== "1") throw new Error("输出不符");
await experiment.close();
const offer = await candidate.propose();
console.log(offer.state);
```

`pending` 表示等待用户决定。需要保留连接直到用户审阅完毕，见下方等待示例。未提交的候选在关闭时丢弃。仅需直接送审时使用 `current.propose(reason, change)`。改接指定输入可用 `current.previewInput(target, source, { reason })` 私下试验，或用 `current.replaceInput(target, source, { reason })` 送审。端口取自同一份只读快照中的当前定义。

在上段代码后、函数返回前，终端脚本可以明确等待操作者完成审阅。

```js
const { createInterface } = await import("node:readline/promises");
const terminal = createInterface({
  input: process.stdin,
  output: process.stdout,
});
try {
  await terminal.question("请在工作台审阅完成后按回车结束连接。");
} finally {
  terminal.close();
}
```

要在同一帧比较多个元件，用 `await doc.sample(ids)`。省略 ID 时读取当前实例。一次最多 2048 个元件，超过时缩小选择。匹配失败返回 `available: false`。显示器的 `display` 按端口顺序保留接收的二进制值，`ports` 是当前输入，缺失的接收数据不能当作零。
