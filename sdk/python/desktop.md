# 在 Python 中接手打开的电路

要从已有的 Codex 对话操作电路，在「助手 → 助手设置 → Codex」里允许查看和编辑已打开的电路，回到对话输入 `@` 选择 Vibe Logisim。在同一处关闭电路访问后，已接入的脚本无法继续访问画布。仍可点「助手」顶部的标题找回这份工程中用过的对话，或点「从 Codex 打开对话…」查找其他对话。

独立 Python 脚本则在工作台「文件 → 外部连接」勾选「允许本机脚本访问并编辑打开的电路」。启用后，同一系统用户下的本机程序可以发现当前文档、读取未保存内容并直接提交可撤销的编辑。设置随工作台保留，取消勾选会断开脚本连接。

```sh
./vibelogisim live list --json
./vibelogisim live inspect --file example.circ --json
./vibelogisim live render diagram.png --file example.circ --circuit main
```

如果 `live list --json` 成功返回 `[]`，请确认电路已在工作台打开，并核对相应的访问设置。

`ACCESS_DENIED` 表示当前进程无权连接本机工作台，无法据此判断电路访问开关的状态。在 Codex 中遇到这个错误时，按客户端规则为失败的只读查询申请本次连接权限。获准后只重查这一项。无法申请、未获准或仍受限时请停止。不要改用磁盘副本，也不要重跑包含 `apply` 或 `replace` 的脚本。

将下例保存为脚本，在反相器示例的副本上运行 `./vibelogisim run example.py`。脚本读到同一份文档和实际选区，可以沿用普通工程的草稿、接线和独立实验接口。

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

[从已有信号接出支路](construction.md)介绍按位取线、按行列分支、用 `with c.route() as r` 一起安排多条线和保留原图的检查。只想看效果时省略 `apply`。草稿上的 `picture` 默认画主电路，可传 `circuit` 指定定义，也可用 `row` 绘制属于当前草稿修订的实测结果。请用新文件名。

多个窗口可以用 `Project.windows()` 查找，再以 `Project.attach(window=...)` 选择。未命名文档也可连接。指定路径只匹配已开放的当前文档，找不到时会报错。独立文件使用 `Project.open(path)`。尚未提交的草稿在退出时自动丢弃。

在一个程序里反复查引用或接手多份文档，可以用 `with Client() as client:`。首次使用 `client.windows()`、`client.reference(text)` 或 `client.change(text)` 时建立查询连接，每次都重新查询。每个 `client.attach(...)` 都独立接入一份文档，可分别关闭。退出 `with` 或调用 `client.close()` 释放其余连接，保留工作台的集成设置。同一 Client 请依次调用。工作台的保存和撤销由用户控制，只有独立工程提供 `save`、`export`、`undo` 和 `redo`。

`doc.source()` 取得当前分支的 UTF-8 原文，`doc.replace(xml)` 可一次提交整份修改。编辑保留外部库声明。画布操作共用工作台的撤销历史、仿真更新和保存设置。回执的 `dirty`、`saved` 分别说明未保存状态和本次是否已自动保存。若收到 `detached`，说明提交已完成且窗口又有变化，需重新连接。手动保存模式仍通过窗口保存。独立实验从初态开始。使用 `doc.signals()` 可读取匹配的现场帧，`doc.picture("diagram.png")` 可导出静态图，均不推进时钟。

在同一份文档里切换子电路或选中其他元件，已经写好的草稿仍指向原来的电路。工作台会等正在进行的拖动、接线或属性输入结束，最多等待 10 秒。如果操作未结束，或手动改动已经改变了文档，提交会返回 `STALE_WORKSPACE`，没有写入，也不会在稍后自行生效。请重新接入并核对新接线，再决定如何修改。

## 查看上次改动

工作台上一次 `doc.apply` 或 `doc.replace` 返回的回执若有 `change`，可直接用 `client.change(receipt["change"])` 查回这次改动。回执已表明 `applied` 时，即使缺少引用或分支已断开，也不要重复提交。

换对话时，在已连接的工作台打开「改动」，用记录旁的「复制这条记录」或 Ctrl+C（macOS 用 ⌘C）。以下示例接收含一处 VL# 的整段文字，先列出当时改过的电路，再查其中一个电路后来有没有变化。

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

默认只读摘要。指定 `circuit` 时，三个版本各含该名称的电路 XML，缺少该定义时为 `None`。例如，改动前还没有这张子电路，后来有人从它的输出接了一条新线。比对 `after` 与 `current` 可以看到后来的接线。三个版本只记录设计，无法还原当时的时钟和输入。

`client.attach(change=detail)` 会在原窗口重新核对本次打开的文档与刚读到的 `current` 修订。只有原文档仍在前台且修订相同时才可接入。之后在 `doc.edit()` 的草稿上修改，保留后来接的线。接入前又有人改图时，重新读取并检查差异。关闭重开或断开集成后，请从「改动」重新复制。单独发送 `.circ` 不会带上工作台历史。

也可用命令行查询。把示例编号换成自己的引用。

```sh
./vibelogisim live change "VL#c0ffee123abc" --json
./vibelogisim live change "VL#c0ffee123abc" --circuit main --json
```

## 查看复制时的选区

先建立连接，再选中元件或导线，按 Ctrl+C（macOS 用 ⌘C）。粘贴到对话中会看到类似 `〔主图 › 第二位 · Cout = 0 · VL#c0ffee123abc〕` 的引用。框选空白处也能复制位置。交互时，画布有焦点且鼠标正落在一个显示器上，直接复制即可取下画面，无需点击或暂停。换到另一处后，原引用仍指向复制时的实例。查询时用同一个连接，把示例编号换成实际编号。

```sh
./vibelogisim live reference "VL#c0ffee123abc" --image here.png --json
./vibelogisim live reference "比较 VL#c0ffee123abc 和 VL#1ac2f205823f" --json
```

单处返回一个对象，多处返回按原文排列的数组，保留重复项。遇到 `kind` 为 `change` 的引用，请用 [`client.change(text)`](#查看上次改动) 查改动。找不到的引用会在原位置显示 `error`，退出码为 2。`--image` 仅用于单处，图片只写入新文件。没有当时的图时，`image` 为 `null`，不会拿当前画面补上。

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

`root` 和 `instance` 记录从哪张图沿哪些实例进入 `circuit`。`items` 与 `bounds` 记录当时的对象与范围。`sample.values` 只包含当时能取得的读数，缺少读数时不能推断为 0。时钟和输入可能已变化，即使 `current` 也只说明原文档仍处于活动状态且修订相同。

`Project.reference(text, image="here.png")` 可接收含一处引用的整句话、`VL#` 编号或其后的 12 位小写十六进制字符。`Project.attach(reference=...)` 可接收同样的文本或查询结果，会重新核对来源。`inactive` 表示需先切回原文档，`changed` 表示已改图，两种情况都能查看保留的引用，不能直接据此连接。引用只在本机暂存，关闭原文档、断开连接或缓存已满后可能需要重新复制。

## 让读者回到图中

在工作台打开[反相器示例](examples/inverter.circ)的副本 `example.circ`。下例给同一处接线生成[局部图](projects.md#标出一段接线)和 Markdown 链接。链接生成后工作台保持原视图，读者可以稍后再点击。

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

如果收到的是画布引用，改用 `client.attach(reference=text)`。以下例子假定复制时只选了一段导线。即使同一定义在主图中放了两次，也应从原来的入口沿实例路径找到它。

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

`client.location(*targets, mark=...)` 至少需要一个元件、端口或线段，均须来自这个客户端接入的同一文档、同一张图和同一个实例。要比较两处，可以分别生成两个链接。未应用的草稿和独立文件可出图。只有对方明确要求“现在指给我看”时才用 `client.show(*targets, mark=...)` 立即在工作台指出，也会返回链接。

链接只在本机有效，可以在脚本退出后打开。若浏览器显示「在工作台中查看」，点击该按钮即可定位。请保持原文档处于活动状态。工作台暂存最近 128 个链接。切换或重开文件、改动电路或依赖、断开集成后，原链接可能失效。链接指向当前的图面，无法恢复复制时的输入和时钟。需要解释当时的现象时，保留当时的图片或读数。

## 让报告里的图与读数相符

上例添加同相输出后，即使还没保存，也能在同一个工作区里运行下面的脚本。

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
    doc.picture("diagram.png", row=result.rows[0])
```

每组都需要给出这版电路的全部输入。加了新输入后，旧用例可能没有实测值。需要全部通过时用 `result.assert_passed()`。单独分析时，`failed` 列出实测不符的行，`unavailable` 列出无法测量的行。

传入一行测量结果时，绘图器在独立初态施加该行输入，再核对实测输出。读数来自其他修订、输出未知或重测不符时不会生成图片。静态图和用例配图都只新建文件，不覆盖已有图片。工作区连接不导入外部库或新图片文件，添加这些依赖时请使用独立工程。

## 一次性连接

希望只读或逐次审阅建议时，展开「文件 → 外部连接 → 一次性连接」。以下说明适用于这种模式。一次性连接的快照没有 `circuit.picture` 所需的图面数据，其 `show` 用于提示用户选择查看位置，和 `Client.show` 的即时定位不同。

`Desktop` 读取桌面窗口里**包含未保存修改**的电路。脚本可以追踪连接、读取当前仿真信号、做独立实验、把建议送回同一窗口。桌面用户决定是否应用，之后仍可在工作台撤销。连接不提供指定文件路径、读取原文、保存、撤销或控制现场时钟的接口。

一次性邀请与前面的 `Project.attach` 独立。后者允许多个程序同时连接。切换右栏的对话不会授予或撤销电路访问权。

## 从一次性邀请开始

1. 在桌面打开电路。展开「文件 → 外部连接 → 一次性连接」，选择「Python」和「复制启动命令」。
2. 在本机终端运行命令，Windows 用 PowerShell。需要 Python 3.10+。可以在命令末尾加空格和自己的脚本路径或导出的 JSON 用例路径。只运行可信脚本，脚本本身具有你在电脑上的文件权限。
3. 回到这个窗口，核对文件和刚发起的请求，允许只读访问。请勿把临时命令转发给别人、写入项目或保存为长期配置。

在交互终端里已有 `desk` 和包含未保存修改的 `doc`，脚本也能使用这两个对象。在一张有元件的图上试读选区和元件位置。

```python
page = desk.inspect()
print(page.circuit, page.view["selection"])
part = doc.circuit(page.circuit).components[0]
print(part.kind, part.location)
```

这里的 `part` 是这张图的第一个元件。要让窗口给人提供位置入口，可以调用 `doc.show(part, message="核对这个元件的接线")`。人点击后才会改变选区。当前入口是子电路实例时，请从 `doc.main` 沿相应实例的 `.inside` 取元件。结束时用 `exit()` 断开。文档变更后，用 `with desk.snapshot() as current:` 取得新快照。

## 把一个失败交回原图

在复制的 Python 命令之后直接附加工作台导出的 JSON 路径。命令会在只读快照中检查指定电路，打印结果，并在发生错误时把首个反例交回窗口。也可以在脚本里使用同一套操作。

```python
from vibelogisim import CircuitTest

test = CircuitTest.load("outputs.json")
report = test.check(doc)
if report.failed:
    doc.show(report)
    CircuitTest.from_failure(report).save("first-failure.json")
```

脚本结束后点「查看用例」，工作台从初态重新测量。连接还在时，点菜单中的电路名核对。点信号名可以回到图中。即使脚本已经退出，收到的用例仍可在该修订中打开。希望把其他输入也带回来时，可以用 `doc.show(part, cases=test)` 指定同一张图上的元件。远程传递只适合短用例，限制见下文的[外部连接协议](../../apps/workbench/src-tauri/src/external/protocol.md)。

「复制首个反例」复制出错的一组输入或到出错步为止的输入变化和该项预期。「导出用例…」保存本次送来核对的全部要求。改完图后，在「仿真 → 电路测试 → 核对用例」重新核对。修改建议和用例是独立的，收到用例无需授权修改。

## 从自行安装的库连接

如果是在自己的 Python 环境里编写程序，选中一段导线，再在「文件 → 外部连接 → 一次性连接」中选择「MCP JSON」和「复制临时配置」。下面的例子手动核对应用路径，并在本机终端读取一次性配置。


```python
import json
from getpass import getpass
from pathlib import Path
from vibelogisim import Desktop

app = Path(input("桌面应用的绝对路径 > "))
server = json.loads(getpass("粘贴一次性 MCP JSON > "))["mcpServers"]["vibe_logisim"]
if Path(server["command"]) != app or server["args"][:1] != ["--mcp"]:
    raise ValueError("请检查工作台和程序路径")

with Desktop.connect(app, server["args"][1]) as desk:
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

`Desktop.connect(app, invitation, approval_timeout=300)` 通过应用的 `--mcp` 适配器等待桌面授权。邀请五分钟内有效，仅可使用一次。拒绝、断开、切换文件、另存为或重开后，重新生成邀请。授权范围是这个窗口中的一个文件，包括其中的电路定义、选区、可见实例和草稿。外部库只暴露电路中使用的接口。

## 读取同一版电路

以下片段都在上面的 `with` 块内使用。

- `desk.inspect()` 打开当前定义，`desk.inspect("sub")` 读取同文件中的其他定义。`page.circuits` 列出可用名称。`page.items` 是第一页，默认 40 项，`page.all_items()` 按同一快照取全。若单页超过工作台的 64 KiB 上限，可用 `desk.inspect(limit=10)` 调小页长。
- `page.connections(["w0"])` 从 1 到 16 个元件或导线 ID 追踪实际连通的位。省略 ID 时使用桌面选区。若 `trace["next"]` 有值，用 `page.connections(trace["ids"], offset=trace["next"])` 翻页。同一快照中的 `contact` 记录可按电气网络 `net` 判断连接。
- `page.signals()` 只读当前可见实例的一帧，可传入元件 ID 列表。没有匹配的现场仿真时返回 `available=False`。仿真运行时多次读取可能位于不同 tick。

对象 ID 只在本次定义和快照中有效。遇到 `SDKError.code == "STALE"` 时重新 `desk.inspect()`，重新识别对象和接点。即使撤销回原来的 `revision`，快照也可能已经改变。SDK 不会把原建议自动重发给新版本。

## 在未保存的电路上复用实验

要查看窗口正在运行的状态，用 `desk.inspect().signals()`。要从上电初态重做实验，用 `desk.snapshot()`。它包含当前文件的未保存修改，实验有自己的输入和时钟。下面这个函数也能直接接收 `Project.open(...)` 打开的工程或 `project.edit()` 创建的草稿。

假设主电路有 4 位输入 D、1 位输入 Clock 和 4 位输出 Q。检查寄存器能否在上升沿采样，并在高电平期间保持结果。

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

这里的 Clock 是普通输入引脚。`set()` 同时施加一批值，等待电路稳定，消耗 0 个 tick。因此两次读数都在 T0，复现时仍按顺序施加三批输入。对带时钟元件的电路，可以用 `run.tick()` 推进一步，或用 `run.until_change("Q", limit=1000)` 等待输出改变。

- `doc.main` 和 `doc.simulate()` 始终从文件的主电路开始，即使桌面正在查看子电路。`doc.simulate("cell")` 以 cell 定义单独启动。要从整机观察其中一个实例，可传入 `observe={"Q": doc.main.one("cell", label="U1").inside.pin("Q")}`。
- `doc` 只读，`doc.path` 为 `None`。元件属性仅含允许分享的字段，例如外设按钮的标签和按键。`component.library` 只表明来源类别，本文件子电路为 `None`。`circuit.width_errors` 返回各处位宽冲突的坐标和位宽。读取端口时按需加载该定义的连接。
- 同一连接同时最多有两个独立实验。每个实验的输入和观察信号各最多 128 个，观察路径最多 32 层。一次 `tick()`、`until()` 或 `until_change()` 最多推进 65,536 个 tick。退出快照会结束它创建的实验，桌面连接保留。
- 已读取的对象和样本保留当时的数据。电路改动或可见实例切换后，后续请求可能返回 `STALE`。重新进入 `with desk.snapshot() as doc` 并从新快照选择对象。脚本不会自动改读磁盘版本。

## 从独立实验到桌面审核

假设画布上只有一个输入引脚 A 和一个输出引脚 Y，地址分别为 `(100, 100)`、`(200, 100)`，用一条水平导线连接。即使这条线还没保存，也可以验证它。

```python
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

每条向量从初态单独运行。时序实验从初态连续运行，tick 0 位于第一次时钟推进前。之后每步先推进时钟，再依次施加该步的输入变化，最后采样。检查期间现场输入和时钟不受脚本控制。

要建议把导线绕到下方，在窗口勾选「允许提交修改建议」，重新读取当前页，用同一组预期在工作台对比前后结果。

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
    last = progress["last"]
    if last and last["id"] == receipt["id"]:
        print(last["state"])
```

**审核期间保持连接。** `propose()` 返回 `pending` 回执，每次只能有一份待审建议。关闭连接会撤回待审建议。工作台在应用前重新检查授权和目标。仿真进行时也能审阅。应用时会核对当时的运行，改动后沿用桌面正常的刷新规则，涉及时序的修改可能重置状态与波形。原本运行的时钟会继续运行，手动暂停的仍暂停。是否落盘由工作台保存策略决定。回执中的 `autoSaveOnApproval` 和 `hadUnsavedChanges` 同时为真时，应用还会保存这份文件先前的草稿改动。

建议限于当前可见定义，可增删导线，或通过 `attributes=[{"component": component_id, "values": {"label": "A"}}]` 修改受支持的元件属性。可附加 `vectors` 和 `sequence` 比较两版结果。完整参数和数量限制见[桌面外部连接协议](../../apps/workbench/src-tauri/src/external/protocol.md)。

## 只换一个输入的来源

在支持此操作的工作台中，可以让工作台自己查找支线、布线、比较各位连接，再按同样的流程审核。假设当前可见电路有输入引脚 A 和 B，想把输出引脚 Y 从 A 改接到 B。在工作台允许提交修改建议后，使用实验中选取端口的同一套方法。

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

传入 `Port` 时，SDK 会核对连接、快照、文档、依赖、修订和电路定义。沿 `.inside` 取得的实例端口只用于观察。要修改共享定义，请在桌面切到该定义后重新读取快照。

也可以直接传入 `(元件 ID, 端口索引)`。这种地址只按当前页解释，无法校验它原来属于哪个快照。下例的 `receiver` 和 `driver` 分别是同一个 `page.connections()` 结果里的接收和驱动端 `kind == "port"` 记录。

```python
receipt = page.replace_input(
    (receiver["component"], receiver["port"]),
    (driver["component"], driver["port"]),
    reason="把第二路输出改接到独立的输入，保留原来的旁路",
    vectors=vectors,
)
```

只会生成一条待审建议，不能同时换属性或手填线路。方向、支路或位宽无法确认时，工作台会拒绝。旧工作台缺少此操作，升级后重新配对才能使用。

## 送审前先在副本上验证

同样把 Y 从 A 改接到 B。如果需要跑完整个测试程序再决定是否送审，用 `preview_input()`。先在工作台允许提交修改建议。下面的例子用同一个函数检查当前电路和改接后的电路。假设两者都是一位信号，Y 原来直接接到 A。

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

需要改线段或属性时，`page.preview(...)` 接受与 `page.propose(...)` 相同的参数。候选可读全文件的电路定义，从 `candidate.main` 进入主图，从 `candidate.circuit(name)` 进入指定定义。请在候选上重新选元件、端口和片段。实验从初始状态开始，能用 `tick()` 和 `until_change()` 跑长时测试。原图和候选共用两个实验名额。原图上的现场仿真照常运行。

创建候选不会弹出审阅。每个连接同时只保留一份候选或一份待审建议。退出 `with` 即丢弃未提交的候选和它的实验。调用 `candidate.propose()` 一次即可将试过的那份改动送审，同时结束候选。工作台展示的前后检查来自它独立执行的 `vectors` 和 `sequence`。程序自己的实验结果由程序报告。只有桌面用户可以应用建议，审阅期间请保持连接。

切换电路或实例、修改或保存文件、撤回权限、断开连接都会使候选失效。重新读取后再试。旧工作台返回 `UNSUPPORTED` 时不会自动送审。
