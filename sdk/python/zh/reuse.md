# 复用子电路，只改一个实例

[English](../reuse.md)

定义描述一张电路，每个放置实例各有运行状态。先让两个寄存器共用设计，再单独改变其中一个的采样沿。

## 复制定义到当前工程

用[复用示例](../examples/reuse.py)生成源文件。下面的命令会检查两个时钟沿，保存重开后复验。省略文件名时只在临时目录运行。

```sh
vibelogisim run --example reuse parts.circ
```

文件里有一张 `Lane`，其中放着 `Memory4`。将 `Lane` 导入新草稿并放置两次。两个寄存器共用时钟，数据各走一路四位总线。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    lane = draft.import_circuit("parts.circ", "Lane")
    top = draft.main
    clock = top.input("Clock", (70, 50))
    for i, y in ((1, 100), (2, 180)):
        unit = top.place(lane, (300, y), label=f"R{i}")
        top.connect(top.input(f"D{i}", (70, y), width=4), unit["D"])
        top.connect(unit["Q"], top.output(f"Q{i}", (480, y), width=4))
        top.connect(clock, unit["Clock"])
    project.apply(draft)
    project.save("pair.circ")
```

`draft.import_circuit(path, circuit=None, *, name=None, rename=None)` 返回导入的本地定义。省略 `circuit` 时选源文件主图。也可传入已保存且未改动的工程定义，例如 `draft.import_circuit(source.main, name="Lane")`，SDK 会再次核对源文件修订。

- 一并复制引用到的本地定义、坐标、外观、引脚绑定、分线器位映射和未编辑的 XML。以后修改源文件不会联动更新副本。
- 同名时明确改名，例如 `draft.import_circuit("parts.circ", "Lane", name="LaneB", rename={"Memory4": "CellB"})`，内部引用同步改写。遇到覆盖、依赖缺失、循环引用或意外绑定到已有引用时，草稿保持原样。
- 库编号按目标重映射，缺失的内置库可补入。只读取所需库，外部库仍按引用加载。目标须已信任同一文件和入口。带专用外设绑定的定义暂不支持导入。
- 目标保留自己的运行版本和选项。SDK 核对接口、端口位置、方向、位宽和逐位连接。跨版本或涉及时序时，仍需用自己的输入序列验证。

## 只让 R1 在下降沿采样

直接改 `draft.circuit("Memory4")` 会影响所有使用处。从主图的 `R1` 进入，对内层放置调用 `specialize`。在两个时钟沿送入不同数据，就能检查采样时机。

```python
from vibelogisim import Project

def check_pair(doc):
    with doc.simulate() as sim:
        sim.set(Clock=0, D1=3, D2=5)
        rising = sim.set(Clock=1)
        assert (rising.read("Q1"), rising.read("Q2")) == (0, 5)
        sim.set(D1=9, D2=12)
        falling = sim.set(Clock=0)
        assert (falling.read("Q1"), falling.read("Q2")) == (9, 5)

with Project.open("pair.circ") as project, project.edit() as draft:
    first = draft.main.one("Lane", label="R1")
    local = first.inside.one("Memory4").specialize("Falling")
    local.definition.one("Register").update(trigger="falling")
    check_pair(draft)
    project.apply(draft)
    project.save("edges.circ")

with Project.open("edges.circ") as reopened:
    check_pair(reopened)
```

`specialize` 从选定定义沿路径向上复制所需的每层祖先定义，旁路仍共享。各层都会检查引脚对应关系，失败不留部分副本。通过返回的放置编辑新定义，旧路径上的对象须重新选取。

分离范围取决于起点。从 `draft.circuit("Lane")` 开始修改时，所有 `Lane` 实例都会受到影响。只改工程中的一处时，从 `draft.main` 开始。

## 新建独立工程

要沿用源文件的运行版本、仿真选项或外部库，用 `Project.new_from_circuit`。

```python
from vibelogisim import Project

with Project.new_from_circuit("parts.circ", "Lane", name="Unit", main="Board") as p:
    with p.edit() as d:
        d.main.place(d.circuit("Unit"), (300, 100))
        p.apply(d)
    p.save("board.circ")
```

省略 `main` 时选中定义成为主图，指定 `main` 时新建空白父图。新工程没有路径，首次保存须选择新文件名。SDK 尽量把外部库改为相对路径并核对目标。撤销、重做也沿用路径调整。

外部库可能执行 Java 代码。确认文件及依赖可信后，才给 `Project.new_from_circuit` 或 `Project.open` 传 `trust_libraries=True`。保存只保留引用。移交时[导出工程](export.md)或保持库及其依赖的相对路径，在接收端重开验证。

## 管理定义和库

| 操作 | 用法 |
| --- | --- |
| 改名 | `stage = draft.rename_circuit("Cell", "Stage")` 同步更新引用及主图名。使用返回的新定义，重建旧名也不能恢复旧引用。 |
| 切换主图 | `draft.set_main(stage)` |
| 删除定义 | `draft.delete_circuit("Unused")`。先切走主图并移除所有引用。至少保留一张定义。 |
| 启用内置库 | `draft.add_library("#Memory")`。直接放置 `draft.main.place("RAM", (600, 100), library="#Memory", bus="separate")` 也会自动补库，失败时不留声明。 |

改名、删除、切主图都接受名字或本草稿中的定义。一次 `project.apply(draft)` 对应一次撤销。

要保留对外部 `.circ` 库的依赖，先保存文件工程。配好 [Java 兼容环境](projects.md#何时需要-java)且确认库可信后，用 `lib = draft.link_library("cells.circ", trust_libraries=True)`，再给 `place` 传 `library=lib`。路径相对工程目录。撤销后若库被替换，重做会失败。需要独立副本时用 `import_circuit`。
