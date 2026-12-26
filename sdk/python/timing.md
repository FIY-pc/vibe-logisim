# 时序仿真，复用一次测量、观察步内动作与编写参考程序

[寄存器短例](sequence.md) · [入门](README.md) · [API](api.md)

单个要求用 `report = case.check(circuit)`。如果运行完成，事后还能用 `report.record.check(other)` 核对另一套预期。即使原要求有失败项，读数仍然可用。

## 沿用自己的表格

例如表里有工位名、输入和预期。把每行的输入和预期交给 `from_rows`，工位名留在原表。把[反相器](examples/inverter.circ)放在脚本旁。

```python
from vibelogisim import Project, Sequence

rows = [("start", 0, 1), ("hold", 0, 0), ("end", 1, 0)]
plan = Sequence.from_rows(({"A": a}, {"Y": y}) for name, a, y in rows)
with Project.open("inverter.circ") as doc:
    data = plan.run(doc.main)

for (name, a, y), step in zip(rows, data.by_step(), strict=True):
    print(name, step.read("Y"))

report = data.check(plan)
assert report.by_step()[1].check("Y").status == "failed"
assert report.record is data
```

只需读数时，可以直接写 `Sequence.from_rows([{"A": 0}, {"A": 1}], observe=["Y"])`，执行到 `run` 即可。只需判定时直接用 `plan.check(doc.main)`。同一份读数还可以用 `data.check(other)` 核对另一套预期。

每行给出相同的完整输入列。第 0 行设初值，后续各行先推进一次内置时钟（如有），再同时施加变化的输入。重复行仍占一步。独立运行支持 1–2049 行，行间保留状态。单行只读初态。交给工作台的时序计划至少需要两行。要分批赋值用 `from_steps`，每行独立上电用 `Vectors`。

`by_step()` 按本次计划返回全部步骤，包括不判分或未测到的步骤。用 `step.tick` 找本次的行，`step.inputs` 是计划输入。判定后 `step.checks` 只列这一步要求的项，`step.check(target)` 查具体判定。缺少该项会抛 `NOT_FOUND`，有预期但未测到的项状态为 `unreached`。先看 `report.completed` 再统计。用 `step.bits(target)` 保留未知位和错误位。

### 把计划放进自己的文件

如果收到的是表格，按上面的方法读取即可。若能自定格式，可将计划和工位名一起存进 JSON 文件。Python 和 Node 都能读取这个文件。名字按这份计划的顺序排列，换序时一起更新。

```python
import json
from pathlib import Path

packet = {"test": plan.to_dict(), "names": [r[0] for r in rows]}
Path("job.json").write_text(json.dumps(packet), encoding="utf-8")
```

另一个程序只需取出 `test`，其余字段仍归调用方处理。

```python
import json
from pathlib import Path
from vibelogisim import Project, Sequence

job = json.loads(Path("job.json").read_text(encoding="utf-8"))
with Project.open("inverter.circ") as doc:
    report = Sequence(job["test"]).check(doc.main)
if not report.completed:
    raise RuntimeError(report.error)
for name, step in zip(job["names"], report.by_step(), strict=True):
    print(name, step.check("Y").status)
```

## 改一项，其余照旧

把 [反相器](examples/inverter.circ) 放在脚本旁。第 0 步的预期也有误。更正第 1 步时，这个错误应当还在。

```python
from vibelogisim import Project, Sequence

case = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}], expected={"Y": {0: 0, 1: 1}})
with Project.open("inverter.circ") as doc:
    report = case.check(doc.main)

revised = report.with_expected("Y", {1: 0})
assert (revised.passed, revised.total) == (1, 2)
assert revised.record is report.record
assert report.compare(revised).incomparable[0].reason == "EXPECTATION"
```

如果只关心第 1 步，用 `data = report.record` 和 `data.check(data.sequence.with_expected("Y", {1: 0}))`，这次只查一项。原报告不变。测量未完成时没有可复用的记录，直接改报告会抛出 `UNAVAILABLE`。

`revised.sequence` 包含这份判定用到的输入和全部要求。用 `revised.sequence.save("plan.json")` 交给 Node 的 `await Sequence.load("plan.json")`，可以对新电路重测。单独的 `revised.to_dict()` 不导出输入过程。要在原文件上复现一处偏差，见[失败记录](evidence.md)。

### 接收方如何查出哪些预期变了

如果发件人已经选好了要复核的项，可[随计划附上](#把计划放进自己的文件)对应的步号和观察目标。若接收者要自行比较两版，把 `report.sequence` 和 `revised.sequence` 分别存成 `before.json` 和 `after.json`。接收端只测一次，在同一份读数上比两份表。

```python
from vibelogisim import Project, Sequence

with Project.open("inverter.circ") as doc:
    current = Sequence.load("after.json").check(doc.main)
if not current.completed:
    raise RuntimeError(current.error)
previous = current.record.check(Sequence.load("before.json"))
changes = previous.compare(current).incomparable
edited = [item.after for item in changes if item.reason == "EXPECTATION"]
print(current.passed, current.total)
print(sum(row.status == "passed" for row in edited), len(edited))
```

这里仅改同一组输入下已有项的预期。新添或删除的项另计。即便改完预期后通过，也不能据此说电路修好了。

## 同一组输入只跑一次

例如有两种寄存器设计要求，分别在上升沿和下降沿收数据。先对电路施加一次输入，在关闭工程后按两套预期判断。

```python
from vibelogisim import Project, Sequence

stimulus = Sequence.from_steps(
    inputs={"D": 6, "Clock": 0},
    steps=[{"Clock": 1}, {"D": 9}, {"Clock": 0}],
    observe=["Q"],
)
with Project.open("cell.circ") as project:
    actual = stimulus.run(project.main)

print(actual.trace("Q"))  # 从第 0 步到第 3 步
rise = stimulus.with_expected("Q", {3: 6})
fall = stimulus.with_expected("Q", {3: 9})
for case in (rise, fall):
    report = actual.check(case)
    print(report.status, report.passed, report.total, report.failed[:1])
```

- 手里已有用例时，直接用 `actual = case.run(circuit)`。它采集所有声明的目标，忽略预期。`from_steps` 的 `expected` 键已自动观察，额外目标才需要写进 `observe`。
- `actual` 是只读的 `Record`。每步的全部输入批次生效并稳定后采一次，包含没有预期的步骤。按步号取 `actual.samples[step]`。外部时钟下样本的硬件时钟计数可以一直为 0。`actual.sequence` 返回不带预期的用例副本。
- `actual.check(case)` 只使用这次读数。可检查较短的相同前缀和部分目标，`report.trace` 和 `report.to_dict()` 只列本次核对的范围。`report.samples` 保留这段时间的原样本及其所有信号，`report.record` 仍是完整记录。初值、动作次序或同批边界改变会抛出 `SDKError`（`INPUTS`），超过末步为 `DURATION`，目标未测为 `NOT_OBSERVED`，预期越界为 `WIDTH`。观察引脚和观察其驱动端是不同查询。
- 记录属于启动时的工程修订和依赖。若运行中修改电路，报告仍引用当初的版本。自动位宽探针按实测位串判断宽度，未接线且无法取得位串时为 `UNRESOLVED`。
- 想再看 Q 的驱动端，用 `more = case.with_observed(("driver", "Q"))` 后显式运行 `more.run(circuit)`。每次 `run(circuit)` 和 `check(circuit)` 都重新仿真。改图后要验证新版本，也要再测。无法取得完整记录时 `run` 抛出 `SDKError`，单次 `check` 的未完成报告没有记录（`report.record is None`）。

## 一个步骤里有多次赋值

这个例子在空工程中搭一个寄存器。`actual.check(case)` 只核对步末，随后单独确认恰好发生一次写入。时钟上升时 D 是 6，同一步稍后变为 9。参考程序只用输入推导 Q。实测还可以看见清零前锁存的值。

```python
from vibelogisim import Project, Sequence

def reference(steps):
    q = 0
    for step in steps:                        # 从第 0 步开始
        for action in step.actions():
            if action.rising("C"):
                q = action.before["D"]
            if action.after["Reset"]:
                q = 0
        yield {"Q": q}

plan = Sequence.from_steps(
    inputs={"D": 6, "C": 0, "Reset": 0},
    steps=[({"C": 1}, {"D": 9}, {"Reset": 1})],
    observe=["Q"],
)
case = plan.with_reference(reference)
with Project.new() as doc, doc.edit() as draft:
    c = draft.main
    reg = c.place("Register", (300, 100), library="#Memory", width="8", trigger="rising")
    c.connect(c.input("D", (60, 100), width=8), reg["d"])
    c.connect(c.input("C", (60, 160)), reg["clock"])
    c.connect(c.input("Reset", (60, 220)), reg["clear"])
    c.connect(reg.out, c.output("Q", (400, 100), width=8))
    actual = case.run(c, actions=True)

assert actual.check(case).status == "passed"
assert actual.trace("Q") == (0, 0)
edge, = (e for e in actual.actions() if e.drive.rising("C"))
assert (edge.drive.tick, edge.drive.index) == (1, 1)
assert edge.drive.before["D"] == edge.after["Q"] == 6
```

- 单独遍历 `plan.actions()` 可以找到第一次满足条件的输入变化。每个动作提供步号 `tick`、本步从 1 起的批次号 `index`、赋值 `values` 和前后全部输入 `before`、`after`。`step.actions()` 只列本步。一个字典里的输入同时赋值，同批只有一对前后状态。若数据和时钟同批改变，沿前值未必是寄存器实际收到的值。
- `with_reference(fn)` 在创建新用例时调用一次普通 Python 函数。它收到按顺序的步骤，`step.expected` 为空，每步产出一份预期字典，跳过用 `{}`。**替换全部旧预期**，保留原观察目标并加入新目标。只想改几个值可用 `with_expected`。保存与加载的 JSON 只含数据。需要换输入重算时保留并重新调用这个函数。
- `run(c, actions=True)` 或 `check(c, actions=True).record` 在同一轮多保留动作前后的稳定样本。`edge.before["Q"]` 和 `edge.after["Q"]` 按原观察目标取整数，含未知或错误位时抛出 `UNKNOWN`，用 `.bits("Q")` 查位串，`.sample` 取原样本。有内置时钟时，实测会在每个非零步的外部赋值前多一项原生推进，`index == 0` 且 `values is None`。记录不含传播中间态。普通记录遍历动作会报 `NOT_RECORDED`。要边运行边处理，可用[仿真观察器](events.md)。

### 保留已经验收过的部分

如果旧用例只在部分步骤检查 Q，可保留第一次上升沿所在的**整步**，从下一步开始换输入并补新检查。沿后的赋值也保留，截点可以是第 0 步。下面继续用前面的寄存器和参考函数。

```python
old = plan.with_expected("Q", {1: 0})
first = next(a for a in old.actions() if a.rising("C"))
continued = old.replace_after(
    first.tick,
    steps=[{"C": 0, "Reset": 0}, {"C": 1}],
    reference=reference,
)
assert [dict(s.expected) for s in continued.steps()] == [{}, {"Q": 0}, {"Q": 0}, {"Q": 9}]
```

`replace_after` 生成新用例。参考函数仍从第 0 步开始计算，前段用于恢复状态，只有新增步骤采用它的预期。省略 `reference` 就只增加输入。若只需原样截取，使用 `prefix`。最终用例至少需要第 0 步和第 1 步。

## 按输出名称核对

写时序要求时可以直接指定本定义内唯一同名的输出引脚。下面检查在第 1 步拉高外部时钟时，寄存器是否把输入 D 的 6 送到 Q。第 2 步改变 D，Q 仍应保持。可用后面的寄存器组示例中的单元复验。

```json
{
  "ticks": 2,
  "inputs": {"D": 6, "Clock": 0},
  "events": [
    {"tick": 1, "input": "Clock", "value": 1},
    {"tick": 2, "input": "D", "value": 9}
  ],
  "watches": [{"pin": "Q", "expected": [{"tick": 1, "value": 6}, {"tick": 2, "value": 6}]}]
}
```

输出引脚移动后仍按名称解析。改名、歧义、缺失或改成输入引脚会让检查不能完成。每个端口只能出现一次。要观察 Q 接到哪个实际驱动端，把上面的 `"pin": "Q"` 改为 `"driver": "Q"`。每次检查都会从当前图的 Q 重新找唯一、整组同序的驱动端，悬空、多驱动、位序不符等情况返回 `UNRESOLVED`。读其他内部端口可以直接写 `component` 和 `port`。三种目标写法互斥。在 `check` 中用 `--circuit` 指定目标定义，在桌面进入这张图后使用「核对用例」。

## 核对内部寄存器并重现反例

[寄存器组示例](examples/register_bank.py) 默认生成的第 17 路在下降沿收数据。要核对它是否在上升沿收下 6、随后保持，可以准备一份 JSON。先在一个空目录生成 `bank.circ`，再运行下面的代码。

```python
from vibelogisim import Project, Sequence

with Project.open("bank.circ") as project:
    cell = project.main.one(label="R17").definition
    reg = cell.one("Register")
    case = Sequence({
        "ticks": 3,
        "inputs": {"D": 6, "Clock": 0},
        "events": [
            {"tick": 1, "input": "Clock", "value": 1},
            {"tick": 2, "input": "D", "value": 9},
            {"tick": 3, "input": "Clock", "value": 0},
        ],
        "watches": [{
            "component": reg.id, "port": reg.out.index,
            "expected": [{"tick": t, "value": 6} for t in (1, 2, 3)],
        }],
    })
    case.save("rise.json")
    before = case.check(cell)
    assert [row.value for row in before.rows] == [0, 0, 9]
    failure = before.failed[0].failure()
    assert failure.port(project) == reg.out
    failure.replay(project, limit=0)

    with project.edit() as draft:
        trial = draft.circuit(cell.name)
        trial.one("Register").update(trigger="rising")
        after = Sequence.load("rise.json").check(trial)
        changes = before.compare(after)
        assert [change.after.tick for change in changes.fixed] == [1, 2, 3]
        assert after.status == "passed" and not changes.regressed
```

草稿退出时丢弃，原文件保持不变。再次验证时，在目标工程中选中相同的电路定义。这里核对第 17 路使用的定义，整个寄存器组的接线需另外验证。

`case.save(path)` 默认创建新文件，已有文件会触发 `FileExistsError`。反复生成同一份用例时，用 `case.save(path, overwrite=True)` 在写完后替换指定文件。此选项同样适用于 `Vectors` 和 `CircuitTest`。`Sequence.load(path)` 读取 UTF-8 JSON，拒绝重复字段、额外字段、越界值和重复事件。文件只含输入、观察地址和预期。调用者指定工程和入口电路。`case.to_dict()` 返回可单独修改的副本。

同一份对象可传给 [桌面](desktop.md) 的 `desk.inspect(cell.name).check_timing(case)`。在已获准的快照上可以用 `case.check(doc.circuit(cell.name))` 获得能定位和[复验](evidence.md)的样本。命令行 `python -m vibelogisim check bank.circ rise.json --circuit Falling4 --json` 使用同一份文件，电路名以实际的 `cell.name` 为准。另给 `--before old.circ` 可比较两版。

## 续写用例，单独改预期

要检查寄存器在两次上升沿之间是否保持原值，先写固定的输入动作和预期。这里第一次写入 6，中途两次改数据，第二次写入 9。

```python
from vibelogisim import Project, Sequence

hold = Sequence.from_steps(
    inputs={"D": 6, "Clock": 0},
    steps=[{"Clock": 1}, {"D": 8}, {"D": 9}, {"Clock": 0}, {"Clock": 1}],
    expected={"Q": {1: 6, 2: 6, 3: 6, 4: 6, 5: 9}},
)
hold.save("hold.json")
case = Sequence.load("hold.json")
edge = next(p for p in case.steps() if p.rising("Clock") and p.before_change("Clock")["D"] == 6)
trial = case.prefix(edge.tick).append({"D": 2}, expected=edge.expected)
trial = trial.append({"Clock": 0}, expected={"Q": 6}).append({"Clock": 1}, expected={"Q": 2})
assert [p.tick for p in trial.steps() if p.rising("Clock")] == [1, 4]

# 若另一个要求是 Q 始终跟随 D，沿用原来五步的所有动作。
follow = case.with_expected("Q", {2: 8, 3: 9, 4: 9})
assert follow.to_dict()["events"] == case.to_dict()["events"]
```

- `case.initial` 是初值，`case.ticks` 是最后一步的步号。`case.steps()` 从第 0 步开始，包含没有输入动作的采样点。`p.before` 和 `p.inputs` 是这一步全部动作前后的输入，`p.batches` 按执行顺序列出每次写入。判断边沿到来前的使能和清零，请读 `p.before_change("Clock")`。例如一步内依次写入 `({"EN": 1}, {"Clock": 1}, {"CLR": 0})`，时钟前已写 EN，还没改 CLR。这个方法排除与时钟同批的赋值，该步没写时钟会报错。它只能回答程序先后写了什么，实际锁存值要看仿真。若数据在时钟后再次改变，步末的组合输出预期也随之改变。推算寄存器应收下的值时，需按写入沿对应的数据单独计算。
- `p.rising(name)` 检查该输入从 0 变到 1，`p.falling(name)` 检查从 1 变到 0。它们只查用例中的外部输入。查看电路内部时钟或根据电路响应决定下一步动作，可用[事件与应答](events.md)。
- `p.expected` 只列出作者为这一步写下的预期。按输出名称 `"Q"`、驱动端 `("driver", "Q")` 或内部地址 `(reg.id, reg.out.index)` 取值。`from_steps` 中写 `observe=["Q"]` 可以只记录 Q。用 `case.run(circuit).trace("Q")` 读出各步的值。
- `case.with_initial(Enable=1)` 添加或改变初值。`prefix(t)` 保留第 0 到第 t 步，t 在 1 和 `case.ticks` 之间。`append(..., expected={...})` 增加一步，可省略预期，`with_expected` 只写指定端口和步号的预期。两者都在已有观察目标中按名称或地址查找。每次修改都返回新用例，原用例仍可核对。

## 一步里发生什么

1. `inputs` 给出所有具名输入引脚的初值，首次传播前同时写入。没有输入时可以省去。外部时钟初值为 1 时不会凭空多出一次上升沿。
2. 第 0 步处理标为 0 的事件，`from_steps` 可用 `at_zero` 单独指定。从第 1 步起先让内置时钟推进一次，再处理该步的事件。同一步多个事件按列表顺序各自传播至稳定。每个事件中的 `values` 一次同时写入所有列出的输入，对应一次 [`sim.set(...)`](events.md)。字典内的键顺序不影响结果。
3. 每步全部事件结束后读取一次，`report.samples[0]` 到 `report.samples[case.ticks]` 都保留。`sample.bits("c230_100:0")` 按元件 ID 和端口取位串。未知位和错误位保留为 `x` 和 `e`，在检查行中对应 `value=None`，无法满足整数预期。

同一步里，数据和时钟同时写入、先改数据、先送时钟可能出现三种不同的锁存结果。

| 动作 | `from_steps` 的 `steps` 中的一项 | 续写一步 |
| --- | --- | --- |
| 同时写入 | `{"D": 9, "Clock": 1}` | `case.append({"D": 9, "Clock": 1})` |
| 先改数据，再送时钟 | `({"D": 9}, {"Clock": 1})` | `case.append({"D": 9}, {"Clock": 1})` |
| 先送时钟，再改数据 | `({"Clock": 1}, {"D": 9})` | `case.append({"Clock": 1}, {"D": 9})` |
| 不改输入 | `()` | `case.append()` |

在 JSON 的 `events` 里，同时写入用一条 `{"tick": 1, "values": {"D": 9, "Clock": 1}}`。分两次写入用两条 `{"tick": 1, "input": "D", "value": 9}` 和 `{"tick": 1, "input": "Clock", "value": 1}`。一个事件只能选一种写法。`values` 不能为空。即使混合两种写法，同一步也不能重复指定同一输入。每个键各占一次输入变化额度。

没有内置时钟时，采样步数仍然前进，`report.clocked` 为假。此时只有事件能改变输入，`row.tick` 是检查步号，`row.sample.ticks` 一直是 0。上面失败的第 1 步因此可以用 `limit=0` 复验。反例保留初值和各批输入的顺序。

## 怎样读结果

```python
with Project.open("bank.circ") as project:
    report = trial.check(project.main.one(label="R16").definition)
# 从第 0 步开始，包括没有写预期的步。按步号切片即可。
q = report.trace("Q")
assert q[1:5] == (6, 6, 6, 2)
```

- `report.trace(target)` 使用与 `from_steps` 相同的目标。例如观察的是 `{"driver":"Q"}` 时用 `report.trace(("driver", "Q"))`。整数轨迹中含未知或错误位的值为 `None`，传 `bits=True` 获得保留 `x` 和 `e` 的原始位串。没有观察该目标或未完成时会报错。

- `report.rows` 每项核对一个端口在一个步骤的预期，包含 `tick`、作者指定的 `pin` 或 `driver`、实际解析的 `component` 和 `port`、`expected`、`bits`、`value`、`status` 和对应的 `sample`。`passed`、`total` 为计数，`failed` 和 `unavailable` 列出失败和未核对的项。
- 省略某个观察的 `expected` 就只记录该信号。全部省略时 `report.status` 为 `unchecked`。缺少输入、端口或位宽不匹配时为 `incomplete`，`report.error` 给出原因。传播失败等运行错误抛出 `SDKError`，不会继续使用旧读数。
- `before.compare(after)` 按步骤和原始查询配对。具名输出或其驱动端移动后仍按名称查找。修复、退步、保持、仍失败分别在 `fixed`、`regressed`、`kept`、`still_failed` 中。到该步为止的输入或事件顺序、预期、观察目标的种类与端口位置等信息、依赖或引擎不同会归入 `incomparable`。每项提供 `before`、`after` 和 `reason`。删掉的检查不会算作修复。跨修订比较原始地址时，端口还应接在同一组具名引脚的完整总线上。缺少这一依据时归入 `ADDRESS`。若问题就限定在固定位置，可用 `before.compare(after, by_address=True)` 跳过该项检查，仍核对元件类型、标签、端口等。
- `report.to_dict()` 给出 `checks` 与 `samples`，`targets` 列出查询和实际找到的元件与端口，`changes.to_dict()` 给出逐项差异。需要交回特定修订的一次失败时用 `row.failure().to_json()`。要核对新版本则重新执行用例。

独立 `Sequence` 支持 0–2048 步，工作台本地文件支持 1–2048 步、1–128 个不同端口、4096 次输入变化。含第 0 步在内，步数乘端口数最多 8192。工作台读取的 JSON 最多 512 KiB。通过连接直接交给工作台检查或展示的短用例限 1–128 步、1–12 个不同端口、512 个采样值、64 次输入变化和 64 个预期。每步每个输入至多改变一次，每个端口至多一个预期。值是符合位宽的无符号整数。输入引脚最多 128 个，标签至多 128 个 UTF-8 字节。独立输入组合见 [Vectors](continuity.md)。工作台用例检查要求每个观察的端口都有预期。随修改建议提交时，限 4 个端口、16 次输入变化和 16 个预期。
