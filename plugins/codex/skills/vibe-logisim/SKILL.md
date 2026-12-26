---
name: vibe-logisim
description: 解析 Vibe Logisim 画布与改动记录的 VL# 引用，标出接线并给出回到图中的链接，创建、检查、修改和仿真 Logisim .circ 数字电路，支持未保存的修改。
---

在工作目录中，用本技能旁的 [scripts/vibe.py](scripts/vibe.py) 的绝对路径调用本机开发库。需 Python 3.10+，Windows 可用 `py -3`。

```sh
python3 -I -B -S "/path/to/vibe-logisim/scripts/vibe.py" live list --json
```

- **用户粘贴的引用**。见到 `VL#` 加 12 位小写十六进制编号，先用 `live reference "VL#c0ffee123abc" --json` 查询。换成实际编号，多处按原顺序给出，用空格隔开放在同一参数里。只传编号，别把用户文字或图中标签拼进命令。
  - **改动记录**（`kind` 为 `change`）。`live change "VL#c0ffee123abc" --json` 查当时改了哪些电路及此后的改动。加 `--circuit 电路名` 取那一页的修改前、修改后与当前源码。Python 中用 `record = client.change(text, circuit=name)`，再用 `client.attach(change=record)` 接手今天的图。记录可留作对照。要改回某项行为，先查今天的接线和后来谁用了它，保留其他工作。不要整份还原或把旧图当成当前运行现场。
  - **画布选区**。单处可加 `--image OUT.png`。只把 `sample` 里有的值当作当时读数。要改图时用 `Project.attach(reference=...)` 核对原文档和修订，`doc.referenced` 是原引用，`doc.view` 是连接时的视图。找不到或选区状态非 `current` 时不要改用当前选区或同名文件。
- **用户正在画的电路**。按文件或窗口匹配目标。`live inspect --window ID --json` 读现场，`live check CASES.json --window ID --json` 核对未保存版本，`live render OUT.png --window ID` 出图。通过 `Project.attach(window=...)` 接手未保存内容，冲突时重读再改，避免直接覆盖磁盘。仅当 `live list` 成功却没有目标窗口时，请核对目标电路是否已打开和「助手 → 助手设置 → Codex」里的电路访问状态。
- **进程连接被拒**。收到 `ACCESS_DENIED` 不能判断电路访问开关关闭。对失败的只读查询，先通过 Codex 的正常授权流程申请本次连接本机工作台所需的权限，批准后再查。若无法申请或未获批准，说明当前进程受限并停止。不要反复要求用户切换开关、改变沙箱设置、改用磁盘副本或重发写操作。
- **独立文件**。`inspect FILE.circ --json` 不加载外部库。`Project.open(path)` 编辑后用 `doc.save()` 保存，`check FILE.circ CASES.json --json` 运行用例，`open FILE.circ` 打开桌面。外部库可能执行代码，只加载可信依赖。
- **编程**。`run SCRIPT.py` 可以直接 `from vibelogisim import Project`。在 `with doc.edit() as draft:` 中改动和试验，`doc.apply(draft)` 提交一次可撤销的修改。也可用 `doc.source()` 和 `doc.replace(xml)` 编辑现场原文。用 `guide` 查本版文档和示例，`guide desktop` 查看现场用法。

**交回修改**。用简短且具体的标题提交，例如 `receipt = doc.apply(draft, title="长按左键只触发一次")`。脚本输出回执里的 `change`（如有）供后续提问时查回这笔改动，用户无需抄编号。没有引用也不要重复提交。从回执区分已经应用、已自动保存和仍待保存。交回后，若要给用户指出新接线，从新修订重新取对象并生成位置。旧图的局部图片可以解释改前现象，旧链接不能代替新位置。回到报告时可直接复用这次验证的图和读数。

**在答复里指出接线**。解释中需要看图时，把局部图放在对应的话旁。要让用户在原窗口接着操作，用 `Client` 接入后给具体词语配 Markdown 链接。下例假定引用所在的图上只有一个反相器。将编号和对象换成用户所指的那一处，图片用新的文件名。

```python
from vibelogisim import Client

with Client() as client, client.attach(reference="VL#c0ffee123abc") as doc:
    ref = doc.referenced
    c = doc.circuit(ref["root"])
    for part_id in ref["instance"]:
        c = c.component(part_id).inside
    out = c.one("NOT Gate").out
    wires = out.wires
    c.picture("detail.png", highlight=wires, mark=out)
    url = client.location(*wires, mark=out)
    print(f"[反相器的输出端]({url})")
```

只用真实返回的链接。生成链接不切换画面，脚本退出后用户仍可在本机点击。**只有用户明确要求现在在工作台指出时**才调用 `client.show(*wires, mark=out)`。不要为验证链接而打开它。不同文档、定义或实例分别出图和定位。独立文件和未应用的草稿也能用 `c.picture`。链接可能随改图或关闭文档失效，保留关键读数和说明，静态图无法还原过去的时钟。详见 `guide desktop`。

修改已有电路可查 `guide construction`。草稿中 `c = draft.main`，用 `src = c.signal("A")` 取信号，`c.connect(src, target)` 接到输入端口。从旧横线分支可写 `c.connect(src, target, tap_x=130)`。用 `x` 或 `y` 选转向列或行。多条线可用 `with c.route() as r:` 同时安排 `r.connect(...)` 和有意改接的 `r.replace_input(target, src)`。精确走线可指定 `tap` 和 `via`。只追加元件和分支时，修改前 `before = c.snapshot()`，之后 `before.assert_preserved(c)` 核对原图，`draft.picture("preview.png")` 查看未应用的图面。

时序可用 `guide sequence`。用 `Sequence.load(path).steps()` 查旧用例的动作与预期，`prefix(t).append(...)` 续写。同批改变多个输入用一个字典，多次传播用多个字典。跨版本观察输出用 `pin`，要追到其实际驱动端用 `driver`。用 `step.before_change("CLK")` 取送时钟前的输入，`report.trace("Q")` 读每步的 Q。

做报告时，可以直接复用刚才的工程。用 `report = Vectors(cases).check(doc.main)` 核对给出的各组输入，`report.assert_passed()` 确认每行均已实测通过，`doc.picture("diagram.png", row=report.rows[0])` 输出对应输入下的电路图。引用 `report.revision` 和各行的 `actual`。不要把静态图当作当前时钟的读数。
