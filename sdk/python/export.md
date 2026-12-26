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
