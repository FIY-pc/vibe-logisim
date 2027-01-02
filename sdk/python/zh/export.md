# 导出工程 ZIP

[English](../export.md)

`Project.export()` 把可继续编辑的工程、元件库和图片写到新 ZIP。已应用但尚未保存的修改也会打包，未应用的草稿留在本机。导出不保存源文件，也不覆盖已有 ZIP。

## 生成副本

可以用自己的 `board.circ`，也可以先在空目录生成带实时面板的示例。

```sh
vibelogisim run --example peripherals board.circ
```

若工程引用外部库，先核实来源，再用 `Project.open("board.circ", trust_libraries=True)` 打开。第三方 JAR 可能在本机执行代码。

```python
from pathlib import Path
from vibelogisim import Project

with Project.open("board.circ") as project:
    receipt = project.export(Path("copy.zip"))
    print(receipt["entry"], receipt["bytes"])
    print(receipt["logisim"])
    print(receipt["verification"])
```

完整解压到新目录。要在 Vibe Logisim 继续编辑，打开 `receipt["entry"]` 指向的文件，本例为 `project/board.circ`。试改一处，保存并重开，再换个文件名导出。

## 交给使用原版的同学

遇到[交互外设](peripherals.md)，Python SDK 会自动尝试附上原版 Logisim-ITA 2.16 副本。桌面导出窗口可单独选择目标版本，包内目录可能不同。下表适用于 `Project.export()`。

| `receipt["logisim"]` | 打开方式 |
| --- | --- |
| `None` | 没有需要转换的外设。原版支持所用元件和库时，可打开 `receipt["entry"]` |
| `status == "included"` | 保留整个 `logisim/` 目录，用原版 2.16 打开 `receipt["logisim"]["entry"]`，本例为 `logisim/board.circ` |
| `status == "unavailable"` | 用 Vibe Logisim 打开可编辑工程。转换失败的原因见 `receipt["logisim"]["reason"]` |

独立 wheel 随附外设 Java 库，支持实时面板、像素屏、字符屏、带键位或自定义外观的按钮和鼠标输入。导出同一文件内主电路和子电路的这些外设，发送方通常无需安装 Java 或 Node.js。接收方只应加载可信的库。其他第三方库仍需目标环境支持。

### 哪些情况会影响转换

- `onChange` 面板要等信号变化才刷新。SDK 会保留这一时序，跳过原版副本。若实时刷新也符合要求，可[另存实时版](peripherals.md#改已有屏幕为实时刷新)后复测。
- 旧版鼠标输入可能占用子电路引脚。用独立包核对上层接线时，请准备 [JDK 17 或更高版本以及匹配的 Logisim-ITA 2.16 运行文件](projects.md)，将 `VIBE_LOGISIM_JAR` 设为可信 JAR 的绝对路径。上层已有接线控制时，整组仍由上层驱动。新放置的鼠标不占用子电路引脚。
- 只转换同一 `.circ` 文件内的外设。外部电路库中的专用外设会阻止转换。

## 在原版中试用

1. 用手形工具点击画布，再操作键鼠。要进入子电路，在运行中的父电路上用手形工具双击子电路中央。键鼠只控制当前打开的实例。
2. 显存初始为空。运行电路，向屏幕写入数据。在目标机器上检查画面和图标，字体、文字宽度和部分绘制效果可能不同。
3. 另存时选同一目录。移动副本时一起带上 `libraries/`。

两份电路的修改互不同步。要改面板、键位或作品设置，请用 Vibe Logisim 编辑 `project/` 中的工程，再导出。不要用原版覆盖这一份。

## 核对包内文件

- 保留电路定义、元件、工具栏、快捷键和已配置的库工具。外部电路和 JAR 递归收集到 `project/libraries/`，引用改为相对路径。只声明、未配置且未使用的外库会省略。
- 面板图片和按钮图标随电路打包，当前未显示的帧也包括在内。图片缺失、路径冲突、导出时源文件或库改变都可能中止导出。库有变化时请重开复验。
- 同目录其他资料、仿真记录、桌面会话和外部代码动态读取的文件不会自动收录。发送前请检查电路文字、图片和库里的私有信息。

## 解压复查

写出 ZIP 前，SDK 会先解压到空目录，逐份核对文件，重开每个电路，按相对路径查找库和图片。缺件或内容不符时不写出工程包。

系统临时目录不可用时，SDK 会在目标 ZIP 旁创建临时文件夹来完成检查。请选择允许新建文件和文件夹的导出位置。

根目录 `project-version.json` 的 `files` 列出除清单自身以外每个文件的 SHA-256。`receipt["verification"]["files"]` 是这些文件的数量。摘要有助于核对文件是否改变，无法证明来源可信。

清单和回执中的 `sourceRevision` 记录导出前的电路修订，`artifactSha256` 是包内主文件的 SHA-256。重写库路径后两者可能不同。复验时请打开解压后的电路。

| `receipt["verification"]["trial"]` | 可编辑主电路的启动检查 |
| --- | --- |
| `completed` | 内置引擎从初态启动并稳定，有时钟时再推进两个 tick |
| `externalLibraries` | 主文件引用外部库，已跳过试跑。确认可信后再加载 |
| `unavailable` | 内置引擎未完成试跑，请在目标环境打开检查 |

试跑不使用现场仿真状态，也不执行 JAR。请换几组输入核对预期输出，在接收方使用的应用中检查画面和交互。
