# 接手打开的电路

[English](../desktop.md)

要读取或修改尚未保存的内容，先在本机 Vibe Logisim 桌面版打开电路。使用 Python 3.10 或更高版本，安装后的 `vibelogisim` 命令可以直接连接工作台。

| 想做什么 | 从这里开始 |
| --- | --- |
| 让本机脚本直接提交可撤销的编辑 | 用 `Project.attach()` [连接本机脚本](#连接本机脚本) |
| 查看别人从画布复制的位置 | [查看复制时的选区](#查看复制时的选区) |
| 只读一份文件，逐次审阅修改建议 | 用 `Desktop` 建立[一次性连接](#一次性连接) |
| 单独处理磁盘文件 | 用 `Project.open(path)` [打开工程](projects.md) |

## 连接本机脚本

1. 把[反相器示例](../examples/inverter.circ)复制到工作目录，命名为 `example.circ`，在工作台打开副本。使用独立包时，运行 `vibelogisim guide --json`，在 `examples.inverter.path` 对应的脚本旁找 `inverter.circ`。
2. 在「文件 → 外部连接」勾选「允许本机脚本访问并编辑打开的电路」。设置会保留，同一系统用户下的程序可发现当前文档、读取未保存内容并直接提交编辑。取消勾选会断开脚本连接。
3. 在副本所在目录运行以下命令。图片请用新文件名。

```sh
vibelogisim live list --json
vibelogisim live inspect --file example.circ --json
vibelogisim live render diagram.png --file example.circ --circuit main
```

若用桌面便携包，在解压目录把命令名换成 `./vibelogisim`，Windows 用 `.\vibelogisim.cmd`。传入已打开文件的路径。

**从已有 Codex 对话接入**时，在「助手 → 助手设置 → Codex」中允许查看和编辑已打开的电路，回到对话输入 `@` 选择 Vibe Logisim。在同一处关闭访问即可断开。点「助手」顶部标题可找回本工程用过的对话，也可点「从 Codex 打开对话…」。切换对话不改变权限。

### 找不到窗口时

- 返回 `[]` 表示查询成功。请确认目标文档在窗口中处于活动状态，并核对相应的访问设置。
- `ACCESS_DENIED` 表示当前进程无权连接，无法据此判断访问开关状态。在 Codex 中，按客户端规则为失败的只读查询申请本次连接权限。获准后只重查这一项。无法申请、未获准或仍受限时请停止。不要改用磁盘副本，也不要重跑包含 `apply` 或 `replace` 的脚本。
- 多个窗口可用 `Project.windows()` 查找，再以 `Project.attach(window=...)` 选择。未命名文档也能接入。指定路径只匹配已开放的当前文档，找不到会报错。

## 保留原接线，增加一个输出

将下例保存为 `edit.py`，在反相器副本所在目录运行 `vibelogisim run edit.py`。新输出 `Copy` 跟随 `A`，原输出 `Y` 仍取反。只想预览时省略 `doc.apply()` 所在行，退出编辑块会丢弃未应用的草稿。

```python
from vibelogisim import Project

with Project.attach("example.circ") as doc:
    print(doc.view, doc.signals())
    with doc.edit() as draft:
        c = draft.main
        before = c.snapshot()
        copy = c.output("Copy", (280, 180))
        c.connect(c.signal("A"), copy)
        before.assert_preserved(c)
        draft.picture("preview.png")
        print(doc.apply(draft, title="增加同相输出"))
```

脚本会检查原接线是否保留。按位取线、按行列分支和用 `c.route()` 同时安排多条线见[从已有信号接出支路](construction.md)。

草稿配图默认画主电路，可传 `circuit` 指定定义，或传 `row` 绘制同一草稿修订的实测结果。

| 想做什么 | 调用 |
| --- | --- |
| 查看接入时的视图与选区 | `doc.view` |
| 读取一页现场信号，不推进时钟 | `doc.signals()` |
| 在同一帧读取最多 2,048 个元件 | `doc.sample()` |
| 从上电初态另做实验 | `doc.simulate()` |
| 导出静态图，不推进时钟 | `doc.picture("static.png")` |
| 读取 UTF-8 原文、一次提交整份修改 | `doc.source()`、`doc.replace(xml)` |

工作台沿用原有的撤销历史、仿真刷新规则和保存设置。单文件请在窗口手动保存。工程文件夹内自动保存时，先前未保存的修改也可能一起写入。请核对回执。

- `state` 为 `applied` 或 `unchanged`。`dirty` 表示是否仍有未保存修改，`saved` 表示本次是否自动保存。
- 若 `detached` 为真，请重新连接查看现状。**已应用的修改不要重复提交**，即使回执缺少改动引用。
- 在同一文档切换子电路或改选元件，不会改变草稿的目标。工作台最多等 10 秒，让拖动、接线或属性输入结束。操作未结束或文档已有变化时，提交会返回 `STALE_WORKSPACE`，没有写入，也不会稍后自行生效。请重新接入并核对新接线。

工作区编辑保留外部库声明。导入外部库或新图片请用文件工程。只有文件工程向 Python 提供 `save`、`export`、`undo` 和 `redo`。

反复查询可用下例的 `Client`。首次调用 `windows()`、`reference()` 或 `change()` 时建立查询连接，每次重新查询。同一客户端请依次调用。每个 `client.attach(...)` 都有独立连接，可分别关闭。退出客户端代码块或调用 `client.close()` 释放其余连接，保留工作台设置。

## 查看上次改动

若 `doc.apply()` 或 `doc.replace()` 回执中有 `change`，可用 `client.change(receipt["change"])` 查回。换对话时，在已连接的窗口打开「改动」，点「复制这条记录」或按 Ctrl+C（macOS 用 ⌘C）。

粘贴含一处 `VL#` 引用的文字。摘要会列出当时改过的电路，以及此后又有变化的电路。

```python
from vibelogisim import Client

with Client() as client:
    text = input("粘贴一条改动引用 > ")
    edit = client.change(text)
    print(edit["label"], edit["changedCircuits"])
    print("与改动后相比，当前有差异的电路", edit["currentChangedCircuits"])
    if edit["changedCircuits"]:
        name = edit["changedCircuits"][0]
        detail = client.change(text, circuit=name)
        for key in ("before", "after", "current"):
            version = detail[key]
            print(key, version["revision"], version["xml"] or "没有这个电路")
        with client.attach(change=detail) as doc:
            print("当前工程", doc.revision)
```

传入 `circuit=name` 后，三个版本各含该定义的 XML，缺少时为 `None`。比对 `after` 和 `current` 可找到后来接的线。各版本只记录设计，无法恢复当时的时钟和输入。

`client.attach(change=detail)` 会核对原窗口中本次打开的文档是否仍处于活动状态，修订是否仍与刚读到的 `current` 相同。接入后从当前版本建草稿，保留后来接的线。若接入前又有人改图，请重查差异。重开或断开集成后，请重新复制记录。单独发送 `.circ` 不会带上工作台历史。

也可用命令行查询，把编号换成自己的引用。

```sh
vibelogisim live change "VL#c0ffee123abc" --json
vibelogisim live change "VL#c0ffee123abc" --circuit main --json
```

## 查看复制时的选区

开启访问后，选中元件或导线，按 Ctrl+C（macOS 用 ⌘C）。粘贴到对话中会看到类似 `〔主图 › 第二位 · Cout = 0 · VL#c0ffee123abc〕` 的引用。框选空白处也能复制位置。交互时，让画布获得焦点，鼠标停在显示器上，直接复制即可取下画面，无需点击或暂停。

用同一连接查询，把编号换成实际引用。

```sh
vibelogisim live reference "VL#c0ffee123abc" --image here.png --json
vibelogisim live reference "比较 VL#c0ffee123abc 和 VL#1ac2f205823f" --json
```

单处返回一个对象，多处返回按原文排列的数组，保留重复项。找不到的引用会在原位置显示 `error`，退出码为 2。`--image` 只用于单处，图片只写入新文件。没有当时的图片时，`image` 为 `null`。遇到 `kind == "change"` 请[查看上次改动](#查看上次改动)。

```python
from vibelogisim import Project

ref = Project.reference(input("粘贴一处画布引用 > "))
if ref.get("kind") == "change":
    raise ValueError("这是改动记录，请使用 client.change(text)")
print(ref["label"], ref["instance"], ref["items"], ref.get("sample"))
if ref["status"] == "current":
    with Project.attach(reference=ref) as doc:
        print("复制时", doc.referenced["selection"])
        print("连接时", doc.view["selection"])
```

`root` 和 `instance` 记录复制时从哪张图沿哪些实例进入 `circuit`。`items` 和 `bounds` 记录对象与范围。`sample.values` 只包含当时能取得的读数，缺失值不能当作 0。

`Project.reference(text, image="here.png")` 可接收含一处引用的整句话、完整的 `VL#` 编号或其后的 12 位小写十六进制字符。`Project.attach(reference=...)` 可接收同样的文本或查询结果，并重新核对来源。

| 状态 | 下一步 |
| --- | --- |
| `current` | 原文档仍在前台且修订一致，可以接入。选区、时钟和输入可能已变化 |
| `inactive` | 先切回原文档再连接 |
| `changed` | 可查看保留的引用，核对新图后再复制 |

引用只在本机暂存。关闭原文档、断开集成或缓存已满后可能需要重新复制。

## 让读者回到图中

保持 `example.circ` 打开。下例给同一处接线生成[局部图](projects.md#标出一段接线)和 Markdown 链接。生成链接时工作台保持原视图。

```python
from vibelogisim import Client

with Client() as client, client.attach("example.circ") as doc:
    c = doc.main
    out = c.one("NOT Gate").out
    wires = out.wires
    c.picture("detail.png", highlight=wires, mark=out)
    url = client.location(*wires, mark=out)
    print("[反相器的输出端]" f"({url})")
```

收到画布引用时，改用引用接入。下例假定复制时只选了一段导线。即使主图放了两次同一个子电路，也能沿原实例路径找到它。

```python
from vibelogisim import Client

with Client() as client:
    ref = client.reference(input("粘贴一处画布引用 > "))
    with client.attach(reference=ref) as doc:
        c = doc.circuit(ref["root"])
        for part_id in ref["instance"]:
            c = c.component(part_id).inside
        wire, = (w for w in c.wires if w.id in ref["selection"])
        print(client.location(wire))
```

`client.location(*targets, mark=...)` 至少需要一个元件、端口或线段，均须来自这个客户端接入的同一文档、同一张图和同一个实例。比较两处可分别生成两个链接。独立文件和未应用的草稿只能出图。

只有对方明确要求“现在指给我看”时，才用 `client.show(*targets, mark=...)` 立即定位。它也会返回链接。

本机链接在脚本退出后仍可打开。若浏览器显示「在工作台中查看」，点击即可定位。请保持原文档处于活动状态。工作台暂存最近 128 个链接。切换或重开文件、改动电路或依赖、断开集成后，原链接可能失效。链接打开当前图面。解释过去的现象时，请保留当时的图片或读数。

## 让报告里的图与读数相符

[增加输出](#保留原接线增加一个输出)后，在同一工作区运行下例，尚未保存也可以。

```python
from vibelogisim import Project, Vectors

with Project.attach("example.circ") as doc:
    result = Vectors([
        {"inputs": {"A": bit}, "expected": {"Y": 1 - bit, "Copy": bit}}
        for bit in (0, 1)
    ]).check(doc.main)
    result.assert_passed()
    for row in result.rows:
        print(row.inputs, row.actual)
    doc.picture("verified.png", row=result.rows[0])
```

每行都要给出该修订的全部输入。加了新引脚后，旧用例可能没有实测值。要求全部通过时用 `result.assert_passed()`。单独分析时，`failed` 列出实测不符的行，`unavailable` 列出无法测量的行。

传入一行测量结果时，绘图器从独立初态施加该行输入，再核对实测输出。修订不同、输出未知或重测不符时不会生成图片。静态图和用例配图都只新建文件。

## 一次性连接

需要只读或逐次审阅修改建议时，使用一次性邀请。每个窗口只接入一个客户端，范围限于当前打开的一份文件，包括未保存修改、全部电路定义、选区和可见实例。外部库只暴露图上用到的接口。

`Desktop` 可追踪接线、读取现场信号、做独立实验和送审。只有桌面用户能应用和撤销建议。连接不提供按路径选文件、读原文、保存、撤销或控制现场时钟的接口。快照没有 `circuit.picture()` 所需的图面数据。一次性连接与允许多程序同时接入的 `Project.attach()` 相互独立。

### 从一次性邀请开始

1. 打开文件，展开「文件 → 外部连接 → 一次性连接」，选择「Python」和「复制启动命令」。
2. 在本机终端运行，Windows 用 PowerShell。需要 Python 3.10 或更高版本。命令末尾可加空格和可信脚本或导出的 JSON 用例路径。脚本具有你的本机文件权限。
3. 回到原窗口，核对文件和刚发起的请求，允许只读访问。勿转发临时命令，勿写入工程或长期配置。

交互终端和脚本里已有 `desk` 和只读快照 `doc`。在一张有元件的图上试读选区和元件位置。

```python
page = desk.inspect()
print(page.circuit, page.view["selection"])
part = doc.circuit(page.circuit).components[0]
print(part.kind, part.location)
```

这里 `part` 是图上的第一个元件。用 `doc.show(part, message="核对这个元件的接线")` 提供位置入口，用户点击后才会改变选区。若正在查看子电路实例，从 `doc.main` 沿对应实例的 `.inside` 取元件。改图后重新取快照。在交互终端用 `exit()` 断开。

### 把一个失败交回原图

在复制的 Python 命令后附加工作台导出的 JSON 路径。命令会在只读快照中核对指定电路，打印结果并交回首个反例。脚本还可以把反例另存到文件。

```python
from vibelogisim import CircuitTest

test = CircuitTest.load("outputs.json")
report = test.check(doc)
if report.failed:
    doc.show(report)
    CircuitTest.from_failure(report).save("first-failure.json")
```

连接期间点菜单中的电路名核对。脚本退出后，同一修订仍可点「查看用例」。工作台从初态重测，点信号名可定位。要带回更多输入，可用 `doc.show(part, cases=test)` 指定同一张图上的元件。接收短用例无需修改权限，限制见[外部连接协议](../../../apps/workbench/src-tauri/src/external/protocol.md)。

「复制首个反例」复制出错的一组输入，或到出错步为止的输入变化和该项预期。「导出用例…」保存本次收到的全部要求。改图后可在「仿真 → 电路测试 → 核对用例」复验。

### 从自行安装的库连接

选中一段导线。在「一次性连接」选择「MCP JSON」和「复制临时配置」。下例先核对可信的应用路径，再启动适配器。

```python
import json
from getpass import getpass
from pathlib import Path
from vibelogisim import Desktop

app = Path(input("桌面应用的绝对路径 > "))
server = json.loads(getpass("粘贴一次性 MCP JSON > "))["mcpServers"]["vibe_logisim"]
args = server["args"]
if Path(server["command"]) != app or len(args) != 2 or args[0] != "--mcp":
    raise ValueError("请检查工作台和程序路径")

with Desktop.connect(app, args[1]) as desk:
    page = desk.inspect()
    print(page.circuit, page.dirty, page.view["selection"])
    for item in page.all_items():
        print(item["id"], item["kind"])
    trace = page.connections()
    print(trace["pageWidthConflictCount"])
    for contact in trace["items"]:
        if contact["kind"] == "contact":
            print(contact)
```

`Desktop.connect(app, invitation, approval_timeout=300)` 通过应用的 `--mcp` 适配器等待桌面授权。邀请五分钟内有效，只能用一次。请回到原窗口批准请求。拒绝、断开、切换文件、另存为或重开后，请重新生成邀请。

### 读取同一版电路

以下片段都在 `desk` 保持连接时运行。可用交互终端，或把代码放进 `Desktop.connect()` 的代码块中。

- `desk.inspect()` 读取当前定义，`desk.inspect("sub")` 读取 `page.circuits` 中的其他定义。`page.items` 默认列前 40 项，`page.all_items()` 按同一快照取全。单页超过 64 KiB 时，可用 `desk.inspect(limit=10)` 调小页长。
- `page.connections(["w0"])` 从 1 到 16 个元件或导线 ID 追踪连通的位。省略 ID 时使用桌面选区。`trace["next"]` 有值时，用 `page.connections(trace["ids"], offset=trace["next"])` 翻页。同一快照中，`net` 相同的 `contact` 接点相连。
- `page.signals()` 只读当前可见实例的一帧，可传元件 ID 列表。缺少匹配的现场帧时返回 `available=False`。多次读取可能位于不同 tick。

对象 ID 只在本次定义和快照中有效。遇到 `SDKError.code == "STALE"` 时重新调用 `desk.inspect()`，重新识别对象和接点。即使撤销到原来的修订，快照也可能变化。SDK 不会自动重发旧建议。

### 在未保存的电路上复用实验

用 `desk.inspect().signals()` 看现场状态。在 `desk.snapshot()` 上做独立实验时，从上电初态开始，使用独立输入和时钟。下例函数也可用于文件工程和草稿。

假设主图有 4 位输入 `D`、4 位输出 `Q` 和 1 位输入引脚 `Clock`。检查寄存器能否在上升沿采样 6，并在高电平期间输入变为 9 后仍保持 6。

```python
def check_register(doc):
    with doc.simulate() as run:
        run.set(D=6, Clock=0)
        rising = run.set(Clock=1)
        held = run.set(D=9)
        for sample in (rising, held):
            if sample.bits("Q") != "0110":
                return sample.failure("Q", expected=6)

with desk.snapshot() as doc:
    failure = check_register(doc)
    if failure:
        print(failure.port(doc), failure.actual)
        print(failure.replay(doc, limit=0).bits("Q"))
```

这里 `Clock` 是普通输入引脚。`set()` 同时施加一批值，等电路稳定，消耗 0 个 tick。两次读数都在 T0，复现时仍按顺序施加三批输入。有时钟元件时可用 `run.tick()` 推进一步，或用 `run.until_change("Q", limit=1000)` 等待输出改变。

- `doc.main` 和 `doc.simulate()` 从文件主图开始，即使桌面正在查看子电路。单独启动某个定义用 `doc.simulate("cell")`。从主图观察一个实例可传 `observe={"Q": doc.main.one("cell", label="U1").inside.pin("Q")}`。
- 快照只读，`doc.path` 为 `None`。属性只含获准分享的字段，如按钮标签和键位。`component.library` 表示来源类别，本文件子电路为 `None`。`circuit.width_errors` 列出位宽冲突的位置和位宽。读取端口时按需加载连接。
- 同一连接最多同时做两个实验。每个实验最多 128 个输入和 128 个观察信号，观察路径最多 32 层。一次 `tick()`、`until()` 或 `until_change()` 最多推进 65,536 个 tick。退出快照会结束它创建的实验，保留连接。
- 读过的对象和样本保留当时的数据。后续请求若返回 `STALE`，重新取快照并选择对象。SDK 不会自动改读磁盘文件。

### 从独立实验到桌面审核

假设一条水平导线从 `(100, 100)` 的输入引脚 `A` 接到 `(200, 100)` 的输出引脚 `Y`。先核对两种输入和一次跳变。

```python
page = desk.inspect()
vectors = [{"inputs": {"A": n}, "expected": {"Y": n}} for n in (0, 1)]
print(page.check_vectors(vectors)["passed"])
output = next(item for item in page.all_items()
              if item.get("attributes", {}).get("label") == "Y")
sequence = {
    "ticks": 1,
    "inputs": {"A": 0},
    "events": [{"input": "A", "tick": 1, "value": 1}],
    "watches": [{"component": output["id"], "port": 0,
                 "expected": [{"tick": 1, "value": 1}]}],
}
print(page.check_timing(sequence)["status"])
```

每条向量从初态独立运行。时序实验从初态连续运行，tick 0 位于第一次时钟推进前。之后每步先推进时钟，再依次施加该步输入变化，最后采样。现场输入和时钟保持独立。

在同一连接中，勾选「允许提交修改建议」，重读当前页，再建议把导线绕到下方。传入同一组预期，让工作台对比前后结果。

```python
input("在工作台允许提交修改建议后按回车")
page = desk.inspect()
wire, = [item for item in page.all_items() if item["kind"] == "wire"]
receipt = page.propose(
    "把导线下移三格，为中间的标注留出空间",
    remove_wires=[wire["id"]],
    wires=[[(100, 100), (100, 130), (200, 130), (200, 100)]],
    vectors=vectors,
)
input("在工作台点「查看改动」并决定是否应用，然后按回车")
progress = desk.inspect().proposals
last = progress.get("last")
if last and last["id"] == receipt["id"]:
    print(last["state"])
```

**审核期间保持连接。** `propose()` 返回 `pending` 回执，每次只能有一份待审建议。断开会撤回待审建议。仿真期间也能审阅，工作台在应用前核对授权、目标和当时的运行。

涉及时序的修改可能重置状态和波形。原本运行的时钟会继续运行，手动暂停的仍暂停。是否写入文件由工作台保存策略决定。`autoSaveOnApproval` 和 `hadUnsavedChanges` 同时为真时，应用还会保存这份文件先前的草稿改动。

建议限于当前可见定义。可增删导线，或通过 `attributes=[{"component": component_id, "values": {"label": "A"}}]` 修改受支持的元件属性。可附加 `vectors` 和 `sequence` 比较两版结果。完整参数和数量限制见[外部连接协议](../../../apps/workbench/src-tauri/src/external/protocol.md)。

### 只换一个输入的来源

假设当前可见电路有输入 `A` 和 `B`，输出 `Y` 跟随 `A`。允许提交建议后，让工作台把 `Y` 改接到 `B`。工作台会查找支线、布线、比较各位连接。想先跑自己的测试可直接看[送审前先在副本上验证](#送审前先在副本上验证)。

```python
with desk.snapshot() as doc:
    page = desk.inspect()
    circuit = doc.circuit(page.circuit)
    receipt = page.replace_input(
        circuit.pin("Y")[0], circuit.pin("B").out,
        reason="改让 Y 跟随 B，保留 A 的其他接收端",
        vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
                 for a in (0, 1) for b in (0, 1)],
    )
input("请在工作台查看建议并决定是否应用，然后按回车")
```

传入 `Port` 时，SDK 会核对连接、快照、文档、依赖、修订和电路定义。沿 `.inside` 取得的实例端口只用于观察。要改共享定义，请切到该定义后重新取快照。

也可直接传 `(元件 ID, 端口索引)`。这种地址只按当前页解释，无法校验原快照。下例的 `receiver` 和 `driver` 是同一次 `page.connections()` 结果中对应的接收端和驱动端 `kind == "port"` 记录。

```python
receipt = page.replace_input(
    (receiver["component"], receiver["port"]),
    (driver["component"], driver["port"]),
    reason="改让 Y 跟随 B，保留 A 的其他接收端",
    vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
             for a in (0, 1) for b in (0, 1)],
)
input("请在工作台查看建议并决定是否应用，然后按回车")
```

每次改接只生成一条待审建议，不能同时换属性或手填线路。方向、支路或位宽无法确认时，工作台会拒绝。旧工作台缺少此操作时，请升级后重新配对。

### 送审前先在副本上验证

仍用 `Y` 接在 `A` 上的单比特电路。允许提交建议后，用 `preview_input()` 核对两版的全部四种组合。只有原图跟随 `A`、改接后跟随 `B` 才会送审。

```python
def outputs(doc, name):
    with doc.circuit(name).simulate() as run:
        return [run.set(A=a, B=b).read("Y") for a in (0, 1) for b in (0, 1)]

with desk.snapshot() as original:
    page = desk.inspect()
    circuit = original.circuit(page.circuit)
    before = outputs(original, page.circuit)
    with page.preview_input(
        circuit.pin("Y")[0], circuit.pin("B").out,
        reason="改让 Y 跟随 B，保留 A 的其他接收端",
        vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
                 for a in (0, 1) for b in (0, 1)],
    ) as candidate:
        after = outputs(candidate, page.circuit)
        if before != [0, 0, 1, 1] or after != [0, 1, 0, 1]:
            raise ValueError((before, after))
        receipt = candidate.propose()

input("请在工作台审阅这份改动，处理后按回车")
```

改线段或属性时，`page.preview()` 接受与 `page.propose()` 相同的参数。候选可读全文件的电路定义，从 `candidate.main` 进入主图，从 `candidate.circuit(name)` 进入指定定义。请在候选上重新选元件、端口和片段。可用 `tick()`、`until_change()` 跑长时实验。原图和候选共用两个实验名额，现场仿真照常运行。

每个连接只保留一份私下试改的候选或一份待审建议。退出代码块会丢弃未提交的候选和它的实验。调用一次 `candidate.propose()` 将试过的改动送审，同时结束候选。请保持连接，等桌面用户决定是否应用。工作台独立运行 `vectors` 和 `sequence` 并展示对比，程序自己的实验结果由程序报告。

切换电路或实例、修改或保存文件、撤回权限或断开连接都会使候选失效。重读后再试。旧工作台返回 `UNSUPPORTED` 时不会自动送审。
