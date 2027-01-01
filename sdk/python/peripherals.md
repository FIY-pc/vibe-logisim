# 接线、驱动鼠标并检查显示器刷新

这里的显示器对应工作台「外设」里的「自定义面板」（Custom Panel）。用 `devices.display(...)` 创建。要从电路里按地址写入数据，可直接用[显存像素屏或字符显存屏](#逐个写入像素或字符)。这三种画面都能用独立 Python 包创建和编辑，无需安装 Node.js。

鼠标坐标变了，显示器还停在原处。先查 `sim.read("X")`，确认新坐标已经到达显示器的输入端。再查 `sim.received(screen)`，确认显示器最近一次刷新收下了哪些输入。若前后接收内容完全相同，仅凭读数无法判断刷新次数。图层表达式、颜色和最终像素需要另看画面。

## 检查显示器的刷新条件

[可运行示例](examples/peripherals.py) 从空白工程放置按钮、鼠标和显示器，画出坐标和可变色的圆点。它分别保存、重开实时刷新与按标记变化刷新两份工程，向两份电路施加相同的输入。每一步都核对 Mark、X、Y 的端口值和接收值。

在解压版根目录运行，Windows 把 `./vibelogisim` 换成 `.\vibelogisim.cmd`。已安装命令行的环境可直接用 `vibelogisim`。示例可在独立版运行。接入依赖原版元件或外部库的工程时，请使用完整版或匹配的兼容包。

```sh
./vibelogisim run --example peripherals
./vibelogisim run --example peripherals pad.circ
./vibelogisim run --example peripherals --on-change mark.circ
```

任选一条。省略文件名只用临时目录。第二条保留实时版，第三条保留条件版，请使用新文件名。两份图从 Mark、X、Y 全为 0 开始。

| 操作 | Mark | 端口 X | 实时接收 X | 仅 Mark 变化时接收 X |
| --- | ---: | ---: | ---: | ---: |
| 移动鼠标 | 0 | 100 | 100 | 0 |
| 按下并移动 | 1 | 300 | 300 | 300 |
| 保持按下并移动 | 1 | 310 | 310 | 300 |
| 原地松开 | 0 | 310 | 310 | 310 |

第三步两边的导线完全相同。只查端口，连把两种刷新策略写反也能通过。第四步 X 不变，Mark 从 1 变成 0，条件版才收下 310。

在示例的 `check` 里，`observe=screen.signals` 把显示器端口绑定给 `read`。只跑条件版时，可用下面的片段替换循环，单独重现保持按下时的读数。

```python
sim.set(press=1, left=300, top=71)
sim.set(left=310)
assert sim.read("X") == 310
assert sim.received(screen) == {"Mark": "1", "X": "100101100", "Y": "01000111"}
```

`read` 返回整数，`received` 返回按输入名索引的位串，九位的 `100101100` 是 300。整个结果为 `None` 表示当前没有有效接收帧。某个输入未接线时，该项为 `None`。全零位串表示收到了零。在下一次动作前取走设备值，普通样本只保留观察端口。其他设备见[按实例和地址检查 RAM](events.md#按实例和地址检查-ram)。

## 逐个写入像素或字符

在草稿里用 `io = draft.main.peripherals` 取得外设。调用 `io.pixel_screen((300, 100))` 放置 64×64 的 RGB332 像素屏，或用 `io.text_screen((300, 100), bits=16)` 放置 40×25 彩色字符屏。左上角的地址为 0，向右加 1，下一行加一整行的宽度。每个实例独立保存显存，复位时清零。

以字符屏为例，按返回对象的 `signals` 字典接入 Addr、Data、WE、Clk、Clr。将 Clr 置 0，在 WE 为 1 时给 Clk 一个上升沿，把 `0x1E41` 写到地址 41。第二行第二列应显示蓝底黄字 A。让 WE 回到 0，改变 Data 后该字符应保持。将 Clr 拉高会立即清屏。

在运行的工程里取回对应实例的 `screen`，用 `sim.vram(screen)[41]` 核对存下的值。用 `sim.read("Data")` 核对当前总线值时，需先把该端口加入观测。两者可以不同。

## 改已有屏幕为实时刷新

用上面第三条命令生成的 `mark.circ`。只改[显示器的刷新规则](api.md#displayedit)，保留输入和图层，另存到新文件。重开副本后，保持按下移动鼠标，接收值也应该变为 310。

```python
from vibelogisim import Project

with Project.open("mark.circ") as project, project.edit() as draft:
    with draft.main.peripherals.displays.one().edit() as drawing:
        drawing["update"] = "live"
    project.apply(draft)
    project.save("live.circ")
```

要恢复原规则，赋值为 `{"onChange": "Mark"}`。Mark 从 1 变回 0 也会触发接收。

## 接手已有电路

`circuit.peripherals` 从文件工程、草稿中的实际元件读取 `buttons`、`displays` 和 `mice`。只有外设按钮带键位和按帽，原版按钮仍可通过 `circuit.find("Button")` 选取。使用 `.one()` 要求唯一匹配，多个外设可以按 `.location`、键位等筛选。

```python
from vibelogisim import Project

with Project.open("pad.circ") as project:
    with project.edit() as draft:
        devices = draft.main.peripherals
        devices.buttons.one().update(label="选中")
        devices.mice.one().update(y=(179, 0, 8))
        screen = devices.displays.one()
        screen.update_layer("position", content="坐标 ({X}, {Y})")
        project.apply(draft)
    project.save()
    delivery = project.export("edited.zip")
    copy = delivery["logisim"]
    if copy and copy["status"] == "included":
        print(copy["entry"])
    elif copy:
        print(copy["reason"])
```

`project.apply()` 后重新从工程取元件。三个修改共用一次撤销。导出不要求先保存。桌面受限快照只提供授权的电路信息，完整画面和图片编辑需要文件 SDK。

### 交给使用原版的同学

在文件 SDK 中，`delivery["entry"]` 指向可继续编辑的工程。若 `delivery["logisim"]["status"]` 为 `included`，完整解压后用原版 Logisim-ITA 2.16 打开 `logisim/` 下的电路，保留同目录的 `libraries/`。外设 JAR 随独立 wheel 提供，导出常规面板、显存屏、按键和鼠标时，发送方不需要安装 Java 或 Node.js。接收方只应加载来自可信来源的库。

不含这些外设的工程，`delivery["logisim"]` 为 `None`。如果回执为 `unavailable`，可编辑工程仍在包内，`reason` 会说明限制。常见情况有以下三种。

- 原版只支持实时刷新。使用 `onChange` 的自定义面板会保留原更新方式，SDK 不自动生成刷新时机不同的版本。
- 旧版鼠标输入占用了子电路引脚，需要用 JDK 和指定的 [Logisim-ITA 2.16 运行文件](projects.md) 核对上层接线。新建的鼠标输入没有这个要求。
- 外部电路库里的专用外设无法随主文件转换。

## 接线和输入

- `devices.button((x, y), label="切换", key="Space")` 的位置是按钮输出端。可传 `width`、`height`、`radius`、`color` 和 `icon`。读取 `button.appearance`，用 `button.update(key=None)` 取消绑定。接线用 `button.out`，输入刺激直接用 `button`。
- `devices.mouse((x, y), x=(0, 319, 9), y=(0, 179, 8))` 以 X 输出为锚点放置鼠标输入。每个实例独立接收鼠标信号，放在子电路中不会增加芯片引脚。两条轴各写起点、终点、位宽，支持反向和负坐标。四个端口为 `mouse.x`、`mouse.y`、`mouse.buttons`、`mouse.valid`。用 `mouse.attach(screen)` 关联整个屏幕，也可传 `region=(左, 上, 宽, 高)` 限定屏幕像素区域。用 `mouse.attach(None)` 恢复独立操作区。
- `devices.display((x, y), size=(320, 180), inputs={"Mark": 1, "X": 9, "Y": 8})` 的位置是第一路输入的位置。输入声明顺序决定接线顺序。默认实时刷新，可传 `update={"onChange": "Mark"}` 由声明过的输入触发。用 `screen.signals["X"]` 接线或观察。

`size` 是画面像素分辨率。要安排它在电路里的位置和大小，给 `display` 加上 `screen={"x": 70, "y": -160, "extent": 680}`。可从 `vibelogisim` 导入类型 `ScreenPlacement`。三个数都用电路坐标。左上角相对第一脚的偏移量 `x` 和 `y` 各为 −131070 到 131070，长边 `extent` 为 40 到 65535。短边按分辨率比例计算，挡住接线端时会自动让开。省略 `screen` 可自动摆放。

## 改画面

`screen.drawing` 返回当前 `.circ` 中的显示定义副本。改一层用 `screen.update_layer(id, ...)`，组内成员也按 ID 查找。批量改画面可一次编辑原生定义。保留已有输入的顺序、名称与位宽。退出编辑块时，SDK 按工作台的[图层和表达式规则](../../apps/workbench/src/display/studio/README.md)在本地校验。输入名拼错、位段越界或引用未声明素材时，会指出出错的图层并保留原画面。表达式在绘制时才求值，仍需在画面上检查实际显示效果。

```python
with project.edit() as draft:
    devices = draft.main.peripherals
    icon = devices.import_image("marker.png")
    devices.buttons.one().update(icon=icon)
    with devices.displays.one().edit() as drawing:
        drawing.setdefault("assets", {})["mark"] = icon
        drawing["layers"].append({
            "kind": "image", "id": "pointer", "source": "mark",
            "x": "X", "y": "Y", "width": 18, "height": 18,
            "visible": "Mark",
        })
    project.apply(draft)
```

`import_image` 接受明确指定的静态 PNG、JPEG 或 WebP，最多 16 MiB。返回相对工程的路径，相同内容共用一份图片。导入的图片以内容摘要命名。若外部修改了这类图片，读取和打包时会提示恢复原图或重新导入。已放在工程目录里的有效图片也可以直接填相对路径，例如 `assets/marker.png`。避免绝对路径、上级目录和链接。导入仅暂存，保存或[导出](export.md)时只收录实际引用的图片。撤销后尚未使用的素材可在重做时恢复，已有同名不同内容的文件会阻止写入。
