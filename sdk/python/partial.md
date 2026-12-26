# 接手未完成的电路

想在输入线上原位插入元件，或保住其余旧线和定义，见 [insert_before 与改动核对](changes.md)。

给已有信号增加负载时可直接[从端口或旧线上的一点分支](construction.md)。这里讨论接收端已有线路或其他区域尚未接好的情形。

假设 A 已接到 Tap 和 Y，现在只想让 Y 改接 B。同一张图还有一条位宽不匹配的总线。可以先在草稿里改 Y，保留 Tap、那条总线和手工标注。以下示例假设 A、B、Tap、Y 都是引脚标签。

```python
from vibelogisim import Project

with Project.open("logic.circ") as project, project.edit() as draft:
    sheet = draft.main
    a, b, tap, y = (sheet.pin(name)[0] for name in ("A", "B", "Tap", "Y"))
    for group in sheet.width_errors:
        print([(p["location"], p["width"]) for p in group["points"]])

    assert sheet.same_net(a, tap) and sheet.same_net(a, y)
    sheet.replace_input(y, b)
    assert sheet.same_net(b, y)
    assert sheet.same_net(a, tap)
    project.apply(draft)
    project.save()
```

`connect(source, target)` 从已驱动的信号接到空闲端口。已有线头也算占用。要换掉接收端的私有支线，用 `replace_input(target, source)`。两者都能[指定分支点、首段方向、行列或完整拐点](construction.md#只写自己要决定的行列)，走线路径按来源到接收端的顺序给出。若两端已经逐位同序相接，每位驱动唯一，重复调用会原样成功，保留线形、修订和撤销历史。

一根总线的位序可以沿分线器变化。可用 `part.branch(0)` 选择第一条支路，或用 `part["trunk"]` 选择主干。已有确定驱动的分线器端口或隧道端口可作为来源。给一个空闲分线器端口接线时，另一侧相通的位也会接入，已有驱动会阻止新连接。若分线器一条支路存在位宽错误，可操作范围限于其余能独立核对的位。

- `sheet.width_errors` 按冲突分组列出位置和位宽。`port.net_ids` 给出当前观察内由低到高的网络编号，端口信息不足时抛出 `UNRESOLVED`。一条支路损坏时，可以通过 `port[i].net_id` 和 `port[i].contacts` 查询能独立核对的位。重新改线后要重新读取编号。
- `sheet.same_net(a, b)` 判断逐位连接。两个输出同时驱动同一位时，哪怕当前读数相同，也不能作为已核实的单一来源。
- 无法确认目标、驱动、走线或其他端口和原有故障是否保留时，接线会抛出 `SDKError`，本次操作不改变草稿。捕获错误后可以继续使用前面已完成的修改。
- 局部接线成功仅说明该连接的检查通过。检查行为时应另选输入、观察输出，并在保存重开后核对。有些半成品仍需先补全依赖或修复电路才可运行。

## 改接和追加一起检查

例如仍要保留 Tap 观察 A，另加一个输出 Copy 也接 A。若 B 已有一根横线经过第 220 列，可以在同一批里指定 Y 从那里分出。将上例中的 `sheet.replace_input(y, b)` 换成下面几行。

```python
copy = sheet.output("Copy", (360, 300), width=a.width)
with sheet.route() as r:
    r.replace_input(y, b, tap_x=220)
    r.connect(a, copy)
assert sheet.same_net(copy, a)
```

如果 Tap 应当跟着 Y 改看 B，可以在同一批里再写一行 `r.replace_input(tap, b)`，并将接线后的核对改为 `assert sheet.same_net(b, tap)`。原图里 Tap 和 Y 同网，无法据此推断观察目的。

- 每个接收端只指定一次。改接只沿私有支线拆到第一个分叉或端口。分支点取自批次开始时的图，而且要在拆线后仍与来源直接相连。指定在将被拆掉的旧线上会拒绝整批。
- 正常退出 `with` 时才统一布线。检查拆线前、拆线后和最终图上的端口逐位关系，已有位宽冲突按位置和宽度分组核对。目标或来源受冲突影响、新增冲突、其他线路意外短接或断开都不能通过。失败时不写入这批接线，进入批次前已经放好的 Copy 仍在草稿上。
- 整图的 `snapshot().assert_preserved(...)` 默认只允许追加。可用 `rewire=原接收端` 限定能改接的支线。图中仍有位宽冲突时，单独核对能确认的支路，再换输入看实际输出。独立版可在支持的电路上检查当前页的位宽冲突，Rust 仿真仍要求位宽一致。

## 在输出和旧负载之间插一个元件

例如要在原信号和所有接收者之间插入选择器。先看清下游再接线。若原总线还分出高、低半字，只查等宽端口会漏掉这两支。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    a = c.input("A", (80, 120), width=4)
    y = c.output("Y", (420, 120), width=4)
    c.connect(a, y)
    old = a.loads
    assert old[0].port.component.label == "Y"
    mux = c.place("Multiplexer", (220, 220), library="#Plexers",
                  width="4", select="1", enable="false")
    c.insert_after(a, entry=mux[0], output=mux.out)
    c.connect(c.input("B", (80, 260), width=4), mux[1])
    c.connect(c.input("Select", (130, 310)), mux[2])
    assert c.same_net(a, mux[0])
    assert c.same_net(y.source, mux.out)
    with c.simulate() as run:
        assert run.set(A=3, B=9, Select=0).read("Y") == 3
        assert run.set(Select=1).read("Y") == 9
```

`port.loads` 列出当前信号上的接收端，`port.drivers` 列出可能提供信号的驱动端。每项的 `port` 指向该端口，`bits` 是按查询端从低到高排列的位号对。例如 `((1, 0), (3, 1))` 表示被查询端的第 1、3 位分别连到了这个端口的第 0、1 位。查询结果固定在读取那一刻，改线后再次读取会得到新的关系。

`port.source` 只在唯一驱动整组同序相接时返回端口。若已知的只是部分接线或位序不同，请查看 `drivers`。遇到双向端口、未知方向或不完整的位网，查询可能抛出 `UNRESOLVED`，可用 `port[i].contacts` 从已知位继续查。

`insert_after` 在原输出到首个分叉或接收端之间改接。要求有一条能独立断开的支线、唯一原驱动和可确认的负载，三个端口等宽。先把未接线的新元件插入，再接其他输入。这样原信号只送到新输入，新输出接回原负载，新输入不会被一起改到自身的输出上。每次操作检查整张图的逐位连接，无法确认时保留原草稿。它不会检查后来接入的电路是否存在组合环。
