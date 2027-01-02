# 在未完成的电路上修一条支线

[English](../partial.md)

`A` 连接 `Tap` 和 `Y`。现在让 `Y` 改接 `B`，`Tap` 仍观察 `A`。图上另一条总线有位宽冲突，可以先改这条支线，保留原总线和手工标注。

## 准备练习文件

已有相同标签和接法的 `logic.circ` 可跳过这一步。否则在空目录运行下面的程序。最后一根线故意把 4 位输入接到 8 位输出。

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as d:
    c = d.main
    a = c.input("A", (60, 80))
    b = c.input("B", (60, 220))
    c.connect(a, c.output("Tap", (360, 80)))
    c.connect(a, c.output("Y", (360, 160)), tap_x=160)
    c.connect(b, c.output("WatchB", (360, 220)))
    bus = c.input("Bus", (60, 380), width=4)
    end = c.output("Unfinished", (360, 380), width=8)
    c.wire(bus.location, end.location)
    p.apply(d)
    p.save("logic.circ")
```

## 改接一个输入

先列出位宽冲突，确认原接法，再改线并另存一份。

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
    project.save("fixed.circ")
```

对练习文件运行 `vibelogisim check fixed.circ`，预期会报 `WIDTH_MISMATCH` 并返回 1。两条支线的断言通过，原总线仍待修复。Rust 仿真要求位宽一致。修好总线、补齐依赖后，重开文件并换几组输入验证。

| 目的 | 调用 |
| --- | --- |
| 给空端口接入信号 | `sheet.connect(source, target)`。只有线头也算占用。 |
| 给已接线的输入换来源 | `sheet.replace_input(target, source)`。只拆到首个分叉或其他端口。 |
| 只在一个接收端前插入新元件 | [`sheet.insert_before(...)`](changes.md) |
| 让新元件的输出接管全部旧负载 | [`sheet.insert_after(...)`](#在输出和旧负载之间插一个元件) |

`connect` 和 `replace_input` 共用[走线参数](construction.md#只写自己要决定的行列)，拐点都按源到目标排列。若两端已经逐位同序相接，且每位驱动唯一，重复调用保留线形、修订和撤销历史。

无法确认来源、目标、走线或其他连接和原有故障是否保留时，SDK 抛出 `SDKError`。草稿里此前完成的修改仍在。

## 逐位核对

- `sheet.width_errors` 按位置和位宽列出冲突组。独立包可以检查受支持电路当前页的位宽冲突。
- `port.net_ids` 按低位到高位列出本次观察中的网络编号。信息不足时抛出 `UNRESOLVED`。可用 `port[i].net_id` 和 `port[i].contacts` 查询已知位。改线后要重读编号。
- `sheet.same_net(a, b)` 判断逐位同序相接。驱动另查。同一位有两个输出驱动，即使当前读数相同也不能算单一来源。
- `part.branch(0)` 选分线器第一支，`part["trunk"]` 选主干。分线器两侧位序可能不同。驱动明确的分线器或隧道端口可以作来源。接到空闲分线器端口时，另一侧相通的位也会接入，已有驱动可能阻止连接。一支有故障时，其他位仍可逐位核对。

[整图保护检查](changes.md)要求连接和位宽都已确定。满足条件后，`snapshot.assert_preserved(sheet)` 默认允许追加。传 `rewire=target` 指定允许改接的原输入。

## 改接和追加一起检查

保留 `Tap` 观察 `A`，另加一个输出 `Copy` 也接 `A`。练习文件里 `B` 的横线经过第 220 列。将上例的 `sheet.replace_input(y, b)` 换成下列几行，输出文件已存在时另取文件名。

```python
copy = sheet.output("Copy", (360, 300), width=a.width)
with sheet.route() as r:
    r.replace_input(y, b, tap_x=220)
    r.connect(a, copy)
assert sheet.same_net(copy, a)
```

若 `Tap` 应跟着 `Y` 改看 `B`，在批次中再写 `r.replace_input(tap, b)`，把最后对 `Tap` 的核对改成 `assert sheet.same_net(b, tap)`。原图同网无法说明观察目的。

- 每个目标只指定一次。分支点须在批次开始时就存在，拆线后仍与来源直接相连。
- 正常退出时统一布线。SDK 在拆线前、拆线后和最终图上核对逐位连接，并按位置和位宽核对原冲突。
- 源或目标受冲突影响、新增冲突、意外短接或断线都会拒绝整批。`Copy` 在进入批次前已放好，仍留在草稿中。

## 在输出和旧负载之间插一个元件

从 `A` 到 `Y` 原有一条四位总线。插入选择器，让 `Y` 可以选 `A` 或 `B`。先看原负载，若总线分出了高低两半，只查等宽端口会漏掉这两支。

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

`port.loads` 列出接收端，`port.drivers` 列出可能的驱动端。每项的 `port` 指向对方端口，`bits` 按查询端从低到高给出位号对。例如 `((1, 0), (3, 1))` 表示查询端的第 1、3 位分别接到对方的第 0、1 位。改线后重新查询。

`port.source` 要求唯一驱动整组同序相接。只接了部分位或位序不同时用 `drivers`。遇到双向端口、未知方向或不完整位网，查询可能抛出 `UNRESOLVED`，可用 `port[i].contacts` 从已知位继续查。

`insert_after` 要求输出到首个分叉或接收端之间有可单独断开的支线，原驱动唯一、负载明确、三个端口等宽。先插入未接线的元件，再接其他输入。这样新输入仍接原信号，旧负载改接新输出。

操作会核对整张图的逐位连接，无法确认时草稿不变。接完其余输入后，还需另查组合环。
