# 从一次采样继续试，或换一版重新验

[English](../continuity.md)

运行 [continuity.py](../examples/continuity.py) 做两个实验。先从寄存器记住 1 的时刻换输入，再比较两张都通过 3/4 的电路。

```sh
vibelogisim run --example continuity
```

| 想做什么 | 用法 |
| --- | --- |
| 查看旧读数，保留未知位 | `point.bits(name)` |
| 在同一设计上换一种后续操作 | `point.fork(doc, limit=...)` |
| 复验一处偏差 | [Failure.replay](evidence.md#留下一个能重现的反例) 返回新样本 |
| 验证新版本 | 重跑原测试，让外部程序根据新电路重新应答 |

## 这一步之后，换一个输入会怎样

先拉高 CLK 写入 1，再把 CLK 和 D 拉回 0。此时寄存器还保存着 1。在新实验中把 D 改为 1，原实验保持 0。下次上升沿会收下不同的值。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    d = c.input("D", (70, 100))
    clk = c.input("CLK", (70, 150))
    q = c.output("Q", (320, 100))
    reg = c.place("Register", (230, 100), library="#Memory",
                  width="1", trigger="rising", Select="low")
    c.connect(d, reg["d"])
    c.connect(clk, reg["clock"], via=((210, 150),))
    c.connect(reg.out, q)
    with draft.simulate() as s:
        s.set(D=1, CLK=0)
        s.set(CLK=1)
        point = s.set(CLK=0, D=0)
        assert point.ticks == 0 and point.read("Q") == 1

        with point.fork(draft, limit=0) as other:
            other.set(D=1)
            assert other.set(CLK=1).read("Q") == 1

        assert s.sample is point
        assert s.set(CLK=1).read("Q") == 0
```

两条路径都在 T0，因为 CLK 是输入引脚。只看时钟计数或最后一批输入，无法知道寄存器此前采到的值。

`fork` 新开一次独立仿真，从上电开始，按顺序重放最近一次重启后的全部输入批次和 tick。到达指定点，逐位核对观察值，吻合才返回新实验。原实验可以继续，也可以已经关闭。

### 哪些状态可以重建

- 使用相同的文档、修订、依赖和引擎。必填的 `limit` 限制内置时钟总 tick 数，`max_batches` 默认允许 4096 批输入。超限时启动前报 `REPLAY_LIMIT`。
- 分叉要求有完整输入历史、至少一个观察信号，且复验读数一致。它重新计算电路状态，无法复制任意桌面现场的 RAM 镜像或传播队列。
- 遇到随机源、文件或其他外部影响，可见读数相同也未必能保证隐藏状态一致。[响应程序](events.md#让一个程序暂时代答)也可能另有状态，`source.responders` 列出它们控制的输入。对这类样本，`fork` 报 `EXTERNAL_STATE`。请带上模型重跑实验。只需复查原输入下的故障时，仍可用 `Failure.replay`。

## 改完后，哪几组输入退步了

按 A 和 B 的与运算检查 Y。第一版把 Y 接到 A，第二版改接 B。两版都通过三行，失败的输入却换了。

```python
from itertools import product
from vibelogisim import Project, Vectors

spec = Vectors([
    {"inputs": {"A": a, "B": b}, "expected": {"Y": a & b}}
    for a, b in product((0, 1), repeat=2)
])
with Project.new() as project, project.edit() as draft:
    c = draft.main
    a = c.input("A", (70, 100))
    c.input("B", (70, 180))
    y = c.output("Y", (260, 100))
    c.connect(a, y)
    project.apply(draft)
    before = spec.check(project.main)
    with project.edit() as candidate:
        c = candidate.main
        c.replace_input(c.pin("Y")[0], c.pin("B").out)
        after = spec.check(c)

changes = before.compare(after)
assert before.passed == after.passed == 3
assert [x.inputs for x in changes.fixed] == [{"A": 1, "B": 0}]
for change in changes.regressed:
    print(dict(change.inputs), dict(change.after.expected), dict(change.after.actual))
```

```text
{'A': 0, 'B': 1} {'Y': 0} {'Y': '1'}
```

依次打印输入、预期整数和实际位串。A = 1、B = 0 这行修好了，原来通过的 A = 0、B = 1 却失败了。

### 编写独立测试表

1. 把含 `inputs` 和 `expected` 的行交给 `Vectors`，也可读取 JSON 数组。每行给齐所有输入和至少一个预期输出，引脚标签需唯一。值是 0 到 2³² − 1 之间且符合位宽的整数。
2. 输入组合不能重复，换列顺序也算重复。SDK 会复制各项值，后续修改原列表不影响旧报告。
3. 对工程、草稿或桌面快照中的电路执行 `spec.check(circuit)`。每行独立上电，首次传播前同时写入全部输入。需要保留前一步状态时，用 [Sequence](sequence.md) 或 [simulate](events.md)。

引擎默认用 `"auto"`。也可指定 `engine="rust"`，装有匹配的兼容运行时时可选 `engine="compatibility"`。

### 阅读差异

`report.rows` 保留每一行。`passed` 和 `total` 是行数。`failed` 包含实际值带有未知位或错误位的行。遇到 `unavailable`，查看 `row.error` 排查缺脚、重名和位宽问题。仿真执行错误会抛出 `SDKError`。

`before.compare(after)` 按具名输入配对，可比较不同文件和修订。列顺序和引脚位置可以不同。每项保留 `before`、`after` 和 `reason`，缺失的一侧为 `None`。

| 分组 | 含义 |
| --- | --- |
| `fixed`、`regressed` | 修复、退步 |
| `kept`、`still_failed` | 两次都通过、两次都失败 |
| `incomparable` | 增删行、预期变化、缺少读数、相关位宽不同、依赖或引擎变化 |

一行检查多个输出时，即使仍归在 `still_failed`，也要看 `change.fixed_outputs` 和 `change.regressed_outputs`。一个输出可能改对了，另一个却改错了。无法比较的行这两项都为空。JSON 对应 `fixedOutputs` 和 `regressedOutputs`。

### 保存测试或结果

- `spec.save(path)` 默认创建新文件，传 `overwrite=True` 可替换已有文件。`Vectors.load(path)` 读取 UTF-8 JSON，拒绝重复字段。`spec.to_list()` 返回可独立修改的副本。桌面连接的 `page.check_vectors(spec)` 也接受同一对象。
- 若 Y 实测不符，退出实验后仍可用 `row.sample.failure("Y", row.expected["Y"])` 保存偏差。`report.to_dict()` 和 `changes.to_dict()` 导出摘要，不含运行状态。

## 在桌面运行中整理接线

[桌面工作台](desktop.md)能在部分编辑后延续当前运行。独立 Python 实验仍绑定启动时的修订。检查改动后的电路时，请重新获取快照。

给正在观察的线拉出一段支线，或在一次编辑内绕开元件，可能保住时钟、寄存器和波形历史。

需要在同一张可见电路上连续只改导线，自动传播已稳定，元件和库不变。工作台会核对实际接点、端口、位宽、可见线段和结点。把交叉处连成结点、接入新端口、先删线再分开补线或接法不明确时，可能重启仿真。

## 运行期间调整输出读数

假设寄存器存着 `0xc7`，输出经过与门和常量掩码接到探针。把掩码从 `0x7f` 改成 `0xff`，探针在同一时刻从 `0x47` 变成 `0xc7`。即使时钟正好为高，寄存器也要等到下一次上升沿才接收新输入。

工作台保留暂停或播放状态。若任一记录信号经过改动的输出，整组波形从当前时刻重新采样，否则保留原记录。

这项接续适用于桌面的内置稳定时序引擎。

- 每次只改一张图上的常量值、位扩展方式、比较器符号模式、移位方式或异或门与同或门的判定规则。逐个实例检查，每条受影响的路径都要有唯一驱动，经过无反馈的组合逻辑，最终接到输出引脚、探针或指示灯等读数端。
- 若还接到寄存器输入、存储器、锁存画面或分线器，工作台会重启仿真。原版运行时、其他后端、已在运行中重布线或改动元件位置、接口的情况也不走这条接续路径。提取或复制子电路不会按位置继承运行状态。
