# 导出可继续编辑的工程

`Project.export()` 把当前工程写到一个新的 ZIP 文件。它包含已应用且尚未保存的修改。未应用的草稿留在本机。导出不保存源文件，也不会覆盖已有文件。

```python
from pathlib import Path
from vibelogisim import Project

with Project.open("board.circ") as project:
    receipt = project.export(Path("copy.zip"))
    print(receipt["entry"], receipt["bytes"])
```

完整解压，在另一目录打开回执中 `entry` 指向的文件，例如 `project/board.circ`。继续编辑后可以再次导出。项目引用外部库时，请先核实来源，确认可信后用 `Project.open(path, trust_libraries=True)`。加载第三方 JAR 可能执行其中的代码。

- 保留整个工程的电路定义、元件、工具栏、快捷键及已配置的库工具。引用的外部电路和 JAR 递归收集到 `project/libraries/`，引用改为相对路径。只声明且未配置、未使用的外库不会随包发送。
- 显示器所有引用的图片（包括未显示的图号）和按钮图标随电路一起打包。缺少图片、路径冲突、库被替换或读取时源文件变化都会中止交付。遇到库改变，请重新打开核对并复验。
- 不附带同目录中的其他资料、仿真留存或桌面会话。电路文字、第三方库和图片本身仍按工程内容交付，发送前请检查这些文件中的私有信息。
- 根目录 `project-version.json` 和回执含 `sourceRevision` 与 `artifactSha256`。前者描述导出前的电路修订，后者是 ZIP 内主文件的 SHA-256。重写库路径后两者可能不同。复验应打开解压后的电路。

## 解压复查

导出会把即将交付的 ZIP 解压到一个空目录，逐份核对内容，重新打开每个电路文件并按相对路径查找组件库和图片。缺件或文件不一致时不会写出工程包。根目录的 `project-version.json` 在 `files` 中列出除记录自身以外每个文件的 SHA-256，适合核对收到的包是否改变。清单不能证明来源可信。

`receipt["verification"]["files"]` 是清单文件数。`receipt["verification"]["trial"]` 只描述解压后 `project/` 主电路的启动检查。

| 值 | 意义 |
| --- | --- |
| `completed` | 用内置引擎从初始状态启动，输入引脚置零，执行两步。请另用预期输入和输出检查功能 |
| `externalLibraries` | 主文件引用外部组件库，未自动运行。确认可信后再加载 |
| `unavailable` | 内置引擎未能完成这次试跑，请在目标环境中打开检查 |

试跑不会使用已打开的仿真状态，不执行 JAR，也不检查原版窗口中的图像或交互。外部程序动态打开的文件不会自动收集。
