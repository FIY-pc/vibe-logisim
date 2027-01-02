# 编写时序测试，复用一次测量

[English](../timing.md)

想先试一下，见[寄存器的两种时钟顺序](sequence.md)。`Sequence` 从上电开始，步骤之间保留状态。

| 要做的事 | 用法 |
| --- | --- |
| 测量并核对预期 | `report = case.check(circuit)` |
| 只测量 | `data = case.run(circuit)` |
| 运行完成后换一套预期 | `report.record.check(other)` |
| 查看同一步内两次写入之间的值 | `case.run(circuit, actions=True)` |
| 每行独立上电 | [Vectors](continuity.md#改完后哪几组输入退步了) |

即使有检查失败，读数仍可能完整。复用前先看 `report.completed`。

## 沿用自己的表格

把[反相器](../examples/inverter.circ)复制到空目录。运行 `vibelogisim guide --json` 查看随包示例路径，电路与 `inverter.py` 在同一目录。

行名留在原表，只把输入和预期交给 `Sequence.from_rows`。第二行重复第一行的输入，故意给了不同的预期。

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

三行读数依次是 `start 1`、`hold 1` 和 `end 0`，`hold` 检查失败。只需读数时，可写 `Sequence.from_rows([{"A": 0}, {"A": 1}], observe=["Y"])` 并执行 `run`。只需判定时，在工程打开期间调用 `plan.check(doc.main)`。

### 按原表逐行取结果

每行给出相同的完整输入列。第 0 行设初值，以后每行先推进一次内置时钟（如有），再同时写入变化的输入，最后采样。重复行也占一步。

独立运行支持 1–2049 行，单行只测初态。工作台的时序计划至少需要两行。要在一步内控制写入顺序，用[分批赋值](#一个步骤里有多次赋值)。

`by_step()` 返回计划中的全部步骤，含不判分或未测到的步骤。

| 字段或调用 | 含义 |
| --- | --- |
| `step.tick`、`step.inputs` | 行号、步末的计划输入 |
| `step.read(target)`、`step.bits(target)` | 无符号整数、原始位串。后者保留未知位 `x` 和错误位 `e` |
| `step.checks` | 本步要求的检查项，未判定时为空 |
| `step.check(target)` | 指定项的判定。有预期但未测到时状态为 `unreached`。本步没有该预期时报 `NOT_FOUND` |

### 把计划放进自己的文件

把下面的代码接在第一段脚本后。若调换行序，行名也要同步调整。`write_text` 会替换已有文件，请选新文件名。

```python
import json
from pathlib import Path

packet = {"test": plan.to_dict(), "names": [r[0] for r in rows]}
Path("job.json").write_text(json.dumps(packet), encoding="utf-8")
```

另一个 Python 脚本只需从 `test` 取出计划。Node SDK 也能读取同样的数据，其余字段由自己的程序处理。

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

接收端输出 `start passed`、`hold failed` 和 `end passed`。

## 改一项，其余照旧

继续用[反相器](../examples/inverter.circ)。原来两步的预期都有误。只更正第 1 步，确认第 0 步仍然失败。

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

`report.with_expected` 返回新报告，保留其他检查和原读数。测量没完成就没有可用的记录，此时会报 `UNAVAILABLE`。

若**只检查第 1 步**，先取 `data = report.record`，再执行 `data.check(data.sequence.with_expected("Y", {1: 0}))`。记录自带的计划不含预期。

`revised.sequence` 包含本次判定用到的输入和全部要求。用 `revised.sequence.save("plan.json")` 保存后可换电路重测。Node 用 `await Sequence.load("plan.json")` 读取。`revised.to_dict()` 的摘要不含输入过程。要在原文件上复现一处偏差，见[失败记录](evidence.md#留下一个能重现的反例)。

### 接收方如何查出哪些预期变了

若已选好要复核的项，可[随计划附上](#把计划放进自己的文件)步号和观察目标。若由接收方自行比较，在上一段脚本末尾加上 `report.sequence.save("before.json")` 和 `revised.sequence.save("after.json")`。

在同一目录运行下面的脚本，只测一次，用同一份读数比对两份计划。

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

第一行 `1 2` 表示两项中有一项通过。第二行 `1 1` 表示改过的那项已通过。增删检查项另计。改过预期后通过，只说明新预期与读数吻合。验证电路修复仍要重测新图。

## 同一组输入只跑一次

在空目录生成一次[寄存器组](../examples/register_bank.py)。保留 `bank.circ`，下文寄存器示例会继续使用。

```sh
vibelogisim run --example register_bank bank.circ
```

选 R16 使用的定义。上升沿前把 D 设为 6，下降沿前改为 9。工程关掉后，用两套要求检查这份读数。

```python
from vibelogisim import Project, Sequence

stimulus = Sequence.from_steps(
    inputs={"D": 6, "Clock": 0},
    steps=[{"Clock": 1}, {"D": 9}, {"Clock": 0}],
    observe=["Q"],
)
with Project.open("bank.circ") as project:
    actual = stimulus.run(project.main.one(label="R16").definition)

print(actual.trace("Q"))  # 从第 0 步到第 3 步
rise = stimulus.with_expected("Q", {3: 6})
fall = stimulus.with_expected("Q", {3: 9})
for case in (rise, fall):
    report = actual.check(case)
    print(report.status, report.passed, report.total, report.failed[:1])
```

轨迹是 `(0, 6, 6, 6)`。按上升沿收数据的要求检查通过，按下降沿收数据的要求检查失败。

### 哪些情况需要重测

- `case.run(circuit)` 采集所有声明的目标，忽略预期。`expected` 中的目标会自动观察，额外目标才需写进 `observe`。
- 只读的 `Record` 保留每步稳定后的样本，包括没有预期的步。按步号取 `actual.samples[step]`。`actual.sequence` 返回不带预期的计划副本。记录属于启动时的工程修订和依赖。
- `actual.check(case)` 可检查相同输入或更短的相同前缀，也能只查部分目标。`report.trace` 和 `report.to_dict()` 只列本次检查的范围。`report.samples` 保留这段时间的原样本和所有信号。`report.record` 仍是完整记录。
- 想再看 Q 的驱动端，用 `more = case.with_observed(("driver", "Q"))` 后执行 `more.run(circuit)`。引脚与其驱动端是两个查询。每次 `run(circuit)` 和 `check(circuit)` 都会重新仿真。改图后也要重测。

| `actual.check(case)` 错误码 | 要核对什么 |
| --- | --- |
| `INPUTS` | 初值、赋值顺序或分批方式不同 |
| `DURATION` | 计划超过已测末步 |
| `NOT_OBSERVED` | 目标未测 |
| `WIDTH` | 预期超出位宽 |

拿不到完整记录时，`run` 抛出 `SDKError`。`check` 遇到绑定问题会返回未完成报告，`report.record is None`。自动位宽探针按实测位串判断宽度，未接线且取不到位串时为 `UNRESOLVED`。

## 一个步骤里有多次赋值

在空工程里搭一个寄存器。上升沿时 D 是 6，同一步稍后变为 9，随后复位清零。参考函数只用输入推导 Q。

先核对步末，再确认这一步只有一次上升沿，且清零前确实锁存了 6。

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

### 区分计划中的动作和实测读数

- `plan.actions()` 依次列出外部输入批次。`step.actions()` 只列本步。每个动作有步号 `tick`、本步从 1 起的批号 `index`、赋值 `values` 和前后全部输入 `before`、`after`。同一批只有一对前后状态。
- `with_reference(fn)` 创建新计划时调用一次函数。函数收到的各步 `step.expected` 为空，从第 0 步起每步产出一份预期字典，跳过用 `{}`。它会**替换全部预期**，保留原观察目标并加入新目标。JSON 只存结果，换输入重算时要保留并重新调用函数。
- `run(c, actions=True)` 或 `check(c, actions=True).record` 还保留每次推进或写入前后的稳定样本。有内置时钟时，每个非零步在外部写入前会多一次推进，`index == 0` 且 `values is None`。记录不含传播中间态。未开 `actions=True` 就遍历实测动作会报 `NOT_RECORDED`。
- `edge.before["Q"]`、`edge.after["Q"]` 取整数。遇到 `UNKNOWN` 时用 `edge.after.bits("Q")` 查位串，用 `edge.after.sample` 取原样本。要在运行中决定下一步，见[事件与应答](events.md)。

### 保留已经验收过的部分

继续用上面的 `plan` 和 `reference`。保留第一次上升沿所在的整步，含沿后的复位。再加两步，释放复位并写入 9。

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

`replace_after` 保留截至选定步骤的全部检查，截点可以是第 0 步。参考函数仍从第 0 步开始计算以恢复状态，只有新增步骤采用它的预期。省略 `reference` 就只加输入。只需原样截取时用 `prefix(t)`。

## 按输出名称核对

JSON 计划可指定本定义内标签唯一的输出引脚。下面检查上升沿时 Q 是否收下 6，以及 D 改变后是否仍保持 6。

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

每个观察目标选一种写法。解析到的同一端口只能出现一次。

| 目标 | 解析方式 |
| --- | --- |
| `"pin": "Q"` | 移动后仍按名称查找。改名、歧义、缺失或改成输入会让检查无法完成 |
| `"driver": "Q"` | 重新查找当前唯一、整组同序的驱动端。悬空、多驱动或位序不符时可能报 `UNRESOLVED` |
| `"component": "c230_100", "port": 0` | 读取本定义中指定的内部端口 |

命令行用 `--circuit` 指定目标定义，桌面进入这张图后使用「核对用例」。

## 核对内部寄存器并重现反例

使用[寄存器组示例](#同一组输入只跑一次)的 `bank.circ`。R17 在下降沿采样。按上升沿收下 6、随后保持的要求检查。保存计划，复验第一处偏差，再在草稿里改触发方式。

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

原读数是 0、0、9。草稿中三项都通过。退出时丢弃草稿，`bank.circ` 保持不变。这里核对 R17 使用的定义，整个寄存器组的接线还需另测。

### 在别处运行已保存的计划

对原文件执行下面的命令，会报告原来的失败项，退出码为 1。换定义时把 `Falling4` 改成实际的 `cell.name`。加 `--before old.circ` 可比较两版。

```sh
vibelogisim check bank.circ rise.json --circuit Falling4 --json
```

- `case.save(path)` 默认创建新文件，已有文件时报 `FileExistsError`。要在写完后替换指定文件，传 `overwrite=True`。同样适用于 `Vectors` 和 `CircuitTest`。
- `Sequence.load(path)` 读取 UTF-8 JSON，拒绝重复字段、额外字段、越界值和重复赋值。文件只含输入、观察目标和预期，由调用者选工程和入口电路。`case.to_dict()` 返回可独立修改的副本。
- [连接桌面](desktop.md)后可用 `desk.inspect(cell.name).check_timing(case)`。在已获准的快照上用 `case.check(doc.circuit(cell.name))`，能得到可定位和[复验](evidence.md)的样本。

## 续写用例，单独改预期

第一次上升沿写入 6，中途两次改数据，Q 都要保持 6。第二次上升沿写入 9。接着试一个更短的计划，再给原来五步换一套预期。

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

| 方法 | 效果 |
| --- | --- |
| `case.with_initial(Enable=1)` | 添加或改变初值 |
| `case.prefix(t)` | 保留第 0 至第 t 步，`0 <= t <= case.ticks` |
| `case.append(..., expected={...})` | 增加一步，预期可省略 |
| `case.with_expected("Q", {2: 8})` | 只改指定项，保留其他预期 |

每次修改都返回新用例。`append` 和 `with_expected` 在已有观察目标中查找。

### 查边沿前的输入

`case.initial` 是初值。`case.ticks` 是最后一步的步号。`case.steps()` 从第 0 步开始，包含没有输入动作的步骤。对其中一步 `p`，查看 `p.before`、`p.batches`、`p.inputs`，依次取得步前输入、各批赋值和步末输入。

若依次写入 `({"EN": 1}, {"Clock": 1}, {"CLR": 0})`，`p.before_change("Clock")` 中已写 EN，还没改 CLR。它也排除与时钟同批的赋值，该步没写时钟会报错。

`p.rising(name)` 和 `p.falling(name)` 分别检查外部输入从 0 变 1、从 1 变 0。沿后若数据又改变，组合输出可能跟着新值变，寄存器仍保留沿前值。数据与时钟同批改变时，请用仿真确认实际锁存值。

`p.expected` 只列这一步声明的预期。可按 `"Q"`、`("driver", "Q")` 或 `(reg.id, reg.out.index)` 取值。只记录时写 `observe=["Q"]`，再用 `case.run(circuit).trace("Q")` 读各步值。

## 一步里发生什么

1. 首次传播前同时写入全部具名输入引脚。没有输入时，JSON 可省略 `inputs`。外部时钟初值为 1 不会凭空产生上升沿。
2. 第 0 步执行 `at_zero` 指定的批次。后续各步先推进一次内置时钟（如有），再按顺序执行输入批次。每批对应一次 [sim.set](events.md)，稳定后才执行下一批。字典内的键顺序不影响结果。
3. 全部批次结束后采样。`report.samples[0]` 到 `report.samples[case.ticks]` 保留各步读数。用 `sample.bits("c230_100:0")` 按已观察的元件 ID 和端口取位串。

| 顺序 | `steps` 中的一项 | 续写一步 |
| --- | --- | --- |
| 同时写入 | `{"D": 9, "Clock": 1}` | `case.append({"D": 9, "Clock": 1})` |
| 数据在先 | `({"D": 9}, {"Clock": 1})` | `case.append({"D": 9}, {"Clock": 1})` |
| 时钟在先 | `({"Clock": 1}, {"D": 9})` | `case.append({"Clock": 1}, {"D": 9})` |
| 不改输入 | `()` | `case.append()` |

JSON 中，同时写入用一条 `{"tick": 1, "values": {"D": 9, "Clock": 1}}`。分两次写入用 `{"tick": 1, "input": "D", "value": 9}` 和 `{"tick": 1, "input": "Clock", "value": 1}`。每个事件只能选一种写法，`values` 不能为空。

没有内置时钟时，`report.clocked` 为假。`row.tick` 是计划步号，`row.sample.ticks` 始终是 0。因此 R17 的反例能用 `limit=0` 复验，仍要保留初值和各批输入顺序。

## 怎样读结果

继续用[续写用例](#续写用例单独改预期)中的 `trial` 和原版 `bank.circ`。

```python
with Project.open("bank.circ") as project:
    report = trial.check(project.main.one(label="R16").definition)
# 从第 0 步开始，包括没有写预期的步。按步号切片即可。
q = report.trace("Q")
assert q[1:5] == (6, 6, 6, 2)
```

`report.trace(target)` 从第 0 步开始，使用计划中的目标，例如 `("driver", "Q")`。未知位和错误位在整数轨迹中对应 `None`，不能满足整数预期。传 `bits=True` 保留 `x` 和 `e`。未观察该目标或运行未完成时会报错。

| `report.status` | 含义 |
| --- | --- |
| `passed` | 所有要求都满足 |
| `failed` | 至少一项实测不符 |
| `unchecked` | 测量完成，未指定预期 |
| `incomplete` | 查看 `report.error`，排查缺少输入、端口或位宽不匹配等问题 |

传播失败会抛出 `SDKError`。`report.rows` 每项含步号、查询、实际解析的元件和端口、预期、位串、整数值、状态和样本。`passed`、`total` 为计数，`failed` 和 `unavailable` 分别列出失败和未核对的项。

### 比较两次报告

`before.compare(after)` 按步骤和原始查询配对。具名输出或其驱动端移动后仍按名称查找。`fixed`、`regressed`、`kept`、`still_failed` 分别表示修复、退步、保持通过和仍失败。每项有 `before`、`after` 和 `reason`。

增删检查项、预期改变、到本步为止输入历史不同、电路或端口变化、依赖或引擎不同，都可能归入 `incomparable`。删掉失败项不算修复。

跨修订比较原始地址时，端口还应接在同一组具名引脚的完整总线上。缺少依据或接法变了，归入 `ADDRESS`。若只比较固定位置，用 `before.compare(after, by_address=True)` 跳过接线检查，仍核对元件类型、标签和端口。

`report.to_dict()` 导出 `checks`、`samples` 和含查询与实际端口的 `targets`。`changes.to_dict()` 导出逐项差异。要交回特定修订的一处偏差，用 `row.failure().to_json()`。

## 计划大小限制

| 用途 | 第 0 步之后的步数 | 端口数 | 采样值上限 | 输入变化上限 |
| --- | --- | --- | --- | --- |
| 独立 `Sequence` | 0–2048 | 1–128 | 8192 | 4096 |
| 工作台本地 JSON 文件，最多 512 KiB | 1–2048 | 1–128 | 8192 | 4096 |
| 通过连接交给工作台检查或展示 | 1–128 | 1–12 | 512 | 64 |

采样值个数按 `(ticks + 1) × 端口数` 计算。每批中每个输入键计一次变化。每步每个输入最多写一次，每个端口最多一个预期。值用符合位宽的无符号整数。输入引脚最多 128 个，引脚标签最多 128 个 UTF-8 字节。

工作台核对用例时，每个观察端口都要有预期。通过连接直接提交最多 64 个预期。随修改建议提交时，最多 4 个端口、16 次输入变化和 16 个预期。

[寄存器短例](sequence.md) · [事件与设备](events.md) · [入门](projects.md) · [API](../api.md)
