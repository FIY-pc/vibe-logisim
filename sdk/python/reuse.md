# 复用已经画好的电路

假设 `parts.circ` 里有一张 `Lane`，里面放了一个 `Memory4`。要把 Lane 接到正在搭的电路上，可以直接拿它当作定义。源文件中的坐标、外观、引脚绑定、分线器各位映射和没有被编辑的 XML 内容随定义保留。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    lane = draft.import_circuit("parts.circ", "Lane")
    a = draft.main.place(lane, (300, 100), label="R1")
    b = draft.main.place(lane, (300, 260), label="R2")
    clock = draft.main.input("Clock", (70, 50))
    draft.main.connect(clock, a["Clock"])
    draft.main.connect(clock, b["Clock"])
    project.apply(draft)
    project.save("pair.circ")
```

`draft.import_circuit(path, circuit=None, *, name=None, rename=None)` 返回导入的本地定义。省略 `circuit` 时选源文件的主图。也可以传入已保存工程的定义，例如 `draft.import_circuit(source.main, name="Lane")`。后一种写法会核对源文件仍为取到定义时的修订。

- 导入沿本文件的子电路引用逐层展开。两个放置引用同一份定义，分别拥有运行时状态。导入完成后再改源文件不会联动修改已导入的定义。外部库仍按引用加载。
- 目标已有同名电路时，明确指定新名字。例如 `draft.import_circuit("parts.circ", "Lane", name="LaneB", rename={"Memory4": "CellB"})`。这会同时改写导入定义中的内部引用。同名覆盖、未找到的依赖、循环引用或意外绑定到已有引用都会拒绝，草稿保留原样。
- 库编号按目标重映射。内置库可以补入，外部库须在目标中已获信任、指向同一个文件并使用相同入口。导入只读取所选定义需要的库，不复制库文件。带有专用外设绑定的定义暂不支持。
- 目标工程保留自己的运行版本和选项。SDK 对照导入前后的原生接口、端口位置、方向、位宽和逐位连接。跨版本或涉及时钟时仍需运行自己的输入序列，检查实际行为。

## 只改 R1 内的存储单元

直接修改 `draft.circuit("Memory4")` 会影响共享定义的所有放置。只改 R1 时，从主图的 R1 进入，沿实例路径找到要分离的放置。

```python
with Project.open("pair.circ") as project, project.edit() as draft:
    first = draft.main.one("Lane", label="R1")
    local = first.inside.one("Memory4").specialize("Falling")
    local.definition.one("Register").update(trigger="falling")
    project.apply(draft)
    project.save()
```

`specialize` 复制选定的定义和通往它的每一层祖先定义，保留旁路引用，检查各层已有实例的引脚对应关系。任何一层失败都不会留下部分副本。返回值是沿新路径取得的放置，旧路径上的对象需重新选取。分离范围取决于从哪张图出发。如果从 `draft.circuit("Lane")` 开始，修改该图中的一个放置，所有使用 Lane 的实例都会看到这次修改。

[完整示例](examples/reuse.py) 会搭出示例源文件、接好两路输入输出、检查两个时钟沿，再保存重开复验。运行 `python sdk/python/examples/reuse.py` 即可。要保留结果，在命令末尾加一个新文件名。

## 从选定定义新建独立工程

如果需要沿用原工程的运行版本、仿真选项或外部库，可以从这个定义开始。

```python
with Project.new_from_circuit("parts.circ", "Lane", name="Unit", main="Board") as p:
    with p.edit() as d:
        d.main.place(d.circuit("Unit"), (300, 100))
        p.apply(d)
    p.save("board.circ")
```

省略 `main` 时所选定义成为主图。给出 `main` 时创建一张空白父图。新工程没有保存路径，须指定新文件名。首次保存会把外部库引用尽量改成相对路径，并核对目标文件。同样的路径调整也用于撤销和重做。

外部库可能执行 Java 代码。只有确认来源和依赖都可信后，才给 `Project.new_from_circuit` 或 `Project.open` 传 `trust_libraries=True`。保存工程不会替你发送库文件。移交时需要保留所需库及其依赖的相对位置，并在接收端重开验证。

## 在草稿中调整已有工程

`stage = draft.rename_circuit("Cell", "Stage")` 更新引用和主图名称，返回新的定义。旧定义即使同名重建也已失效。可用 `draft.set_main(stage)` 切主图，`draft.delete_circuit("Unused")` 只能删除未被使用且并非最后一张的定义。这些操作也接受本草稿中的定义对象。一次 `project.apply(draft)` 只产生一次撤销。

`draft.main.place("RAM", (600, 100), library="#Memory")` 遇到缺失的内置库会一起补齐，放置失败不留下声明。只想添加库可用 `draft.add_library("#Memory")`。

已经保存的独立工程可用 `lib = draft.link_library("cells.circ", trust_libraries=True)` 引用同目录电路库，随后用 `library=lib` 放置库中定义。仅在确认文件及其依赖可信后使用，加载时可能执行外部代码。路径相对工程目录，链接保留对文件的依赖。撤销后库被替换，重做会失败。需要独立副本时使用 `import_circuit`。
