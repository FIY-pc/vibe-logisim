# 从一次采样继续试，或换一版重新验

[完整示例](examples/continuity.py) 包含两个实验。一个从寄存器已经记住 1 的时刻换输入，另一个比较两张都通过 3/4 的电路。运行 `python sdk/python/examples/continuity.py` 即可。

## 这一步之后，换一个输入会怎样

先让时钟上升一次，再拉低，数据脚回到 0。此时寄存器还保存着 1。以下假定已用 `with doc.simulate() as s` 启动实验，CLK 是输入脚。

```python
s.set(D=1, CLK=0)
s.set(CLK=1)
point = s.set(CLK=0, D=0)

with point.fork(doc, limit=0) as other:
    other.set(D=1)
    assert other.set(CLK=1).read("Q") == 1

assert s.sample is point
assert s.set(CLK=1).read("Q") == 0
```

两条路径都在 T0。单看 tick 或最后一批输入会遗漏寄存器此前采到的值。`fork` 在独立实验里从上电开始，按原顺序重放最近一次重启后的全部输入批次和 tick。到指定点后逐位核对所有观察信号，吻合才交出新实验。原实验可以继续，也可以已经关闭。

| 需要的结果 | 操作 |
| --- | --- |
| 查看先前采到的值 | 直接读 `point.bits(name)`，保留未知位 |
| 在相同设计上试另一种后续操作 | `point.fork(doc, limit=...)` |
| 复验已记录的一处偏差 | [失败记录](evidence.md)的 `report.replay(doc, limit=...)`，返回读数 |
| 验证新版本 | 重新执行相同测试，让设备根据新版本的反应重新应答 |

文档、修订、依赖和实际引擎应与原记录一致。必填的 `limit` 是允许重放的总 tick 数，`max_batches` 默认允许 4096 批输入。可以显式调整两者。没有受观察的信号、历史缺失或值不一致时，拒绝分叉。超过预算会在启动前报 `REPLAY_LIMIT`。

分叉适用于有完整输入历史、行为可重复的 SDK 独立实验。它重算电路状态，不能读取任意桌面现场的 RAM 镜像或恢复传播中的队列。遇到外部时钟以外的随机源、文件或其他外部副作用，即使可见读数一致，也不足以证明隐藏状态相同。通过 [`respond`](events.md) 绑定的临时程序可能另有状态，`source.responders` 标记它们拥有的输入。对此类样本，`fork` 报 `EXTERNAL_STATE`，请重新运行带有模型的实验。只需要复查固定输入下的故障时，仍可用 `report.replay`。

## 在桌面运行中整理接线

给正在观察的信号拉出一段支线，或在一次编辑内绕开元件，工作台可以保住当前时钟、寄存器和已记录波形。需要是同一张可见电路上连续的纯导线编辑，仿真已自动传播到稳定状态，元件和库保持不变。程序会按实际接点核对每条线接到的全部端口和位宽，并核对正在显示的线段与结点。十字交叉连成结点、接入新端口、先删线再分开补线或无法确定接法时，可能重新启动仿真。

此处延续的是桌面当前运行。独立 Python 实验仍绑定原修订。改线后要向新设计提问，请重新取得快照并执行检查。先前失败记录保留当时的来源。

## 运行期间调整输出读数

例如，寄存器输出经过与门和常量掩码，再接到探针。把掩码从 `0x7f` 改成 `0xff`，原来存着 `0xc7` 的寄存器仍保留该字节，探针在同一时刻从 `0x47` 变成 `0xc7`。即使时钟正好为高，寄存器也要等到下一次上升沿才接收新输入。暂停和播放都保留。正在记录的信号若有一条经过改动的输出，整组波形从当前时刻重新采样，否则保留原记录。

这项接续适用于桌面采用内置稳定时序引擎的运行。可以修改已有常量的值、位扩展方式、比较器符号模式、移位方式，以及异或门和同或门的判定规则。每次只改一张图上的这类属性。程序检查每个实例，从改动处沿所有分支追到输出引脚、探针、指示灯等读数。每一条路径都要能确定只有一个驱动，且经过的组合逻辑没有反馈。

如果同一常量还接到寄存器输入、存储器、锁存画面或分线器，工作台会重新启动仿真。原版运行时、其他仿真后端、已在运行中重布过线的现场、动过元件或接口的修改也不走这条接续路径。提取或复制子电路不会按位置继承运行状态。Python 的 `simulate()` 仍然对应启动时的设计。

## 改完后，哪几组输入退步了

比较 A、B 输入和 Y 输出的两个候选版本，预期来自与运算。两张图的输入顺序和元件位置可以不同。

```python
from itertools import product
from vibelogisim import Vectors

spec = Vectors([
    {"inputs": {"A": a, "B": b}, "expected": {"Y": a & b}}
    for a, b in product((0, 1), repeat=2)
])
before = spec.check(project.main)
after = spec.check(draft.main)
changes = before.compare(after)
for change in changes.regressed:
    print(dict(change.inputs), dict(change.after.expected), dict(change.after.actual))
```

`Vectors` 接受由 `inputs` 和 `expected` 组成的行，也可以传入 JSON 数组解析后的列表。每行应给出全部有唯一标签的输入引脚，至少指定一个输出引脚。值为 0 到 2³²−1 的整数。重复输入向量即使换了列顺序也会拒绝。调用时复制预期，后续修改原列表不会改写旧报告。

每行都单独启动，整批输入在首次传播前写入。需要前后连续的测试可以使用 [序列检查](sequence.md) 或 [`simulate()`](events.md)。`check` 可指定 `engine="compatibility"` 或 `"rust"`。工程、草稿与桌面快照都可以传各自的电路定义。

- `report.passed`、`report.total` 为计数。`report.rows` 保留每一行，`failed` 和 `unavailable` 分别列出未通过和无法核对的行。实际结果是位串。未知位与错误位会使整数预期失败。缺脚、重名或数值超出位宽时检查行的 `error`，仿真执行错误仍抛出 `SDKError`。
- 从失败行可取 `row.sample.failure("Y", row.expected["Y"])`。即使退出实验也保留这行的采样来源。用 `report.to_dict()` 或 `changes.to_dict()` 导出摘要。摘要不含可继续运行的状态。
- `before.compare(after)` 按具名输入配对。两个目标由调用者明确选取，允许来自不同文件和修订。按逻辑引脚名与位宽比较，移动同名引脚不会自动失去可比性。`fixed`、`regressed`、`kept`、`still_failed` 分别是修复、退步、保持通过和仍未通过。增删向量、期望变化、无法核对、相关位宽、依赖或实际引擎变化会归入 `incomparable`。每项保留 `before`、`after` 两侧记录及原因 `reason`，缺失的一侧为 `None`。


用 `spec.save(path)` 将预期导出到新文件，用 `Vectors.load(path)` 从 UTF-8 JSON 重新读取。保存默认保留已有文件。反复更新脚本产物用 `spec.save(path, overwrite=True)`。加载时拒绝重复字段。`spec.to_list()` 返回可独立修改的数组。桌面连接的 `page.check_vectors(spec)` 同样接受这份对象。

一行里的多个输出可能同时有修复和退步。即便它仍归在 `still_failed` 中，`change.fixed_outputs` 和 `change.regressed_outputs` 也会分别列出本行改对和改错的输出名。JSON 对应 `fixedOutputs` 和 `regressedOutputs`。无法比较的行这两项都为空。
