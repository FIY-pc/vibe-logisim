# 按钮、鼠标和显示器

[English](../peripherals.md)

想根据信号画图形、文字和图片，用「外设」里的「自定义面板」。要按地址写入像素或字符，用[显存屏](#逐个写入像素或字符)。独立 Python 包可搭建、编辑和测试这三种屏幕，无需桌面版、Java 或 Node.js。已有工程若依赖外部库或尚未支持的元件，可能还需要[原版运行环境](projects.md)。

## 检查显示器的刷新条件

鼠标动了，圆点还停在原处。先用 `sim.read("X")` 查导线上的坐标，再用 `sim.received(screen)` 查面板最近一次刷新收下的输入。

[外设示例](../examples/peripherals.py)把按钮和鼠标接到面板，显示坐标和会变色的圆点。它保存并重开两份工程，施加相同的输入，逐步核对 `Mark`、`X`、`Y` 的端口值和接收值。

```sh
vibelogisim run --example peripherals
vibelogisim run --example peripherals pad.circ
vibelogisim run --example peripherals --on-change mark.circ
```

每条命令都会测两版。第一条只用临时目录，第二条保留实时版，第三条保留条件版。请用新文件名。若用桌面便携包，在解压目录把命令名换成 `./vibelogisim`，Windows 用 `.\vibelogisim.cmd`。

三个输入初始都为 0。

| 操作 | Mark | 端口 X | 实时接收 X | 仅 Mark 变化时接收 X |
| --- | ---: | ---: | ---: | ---: |
| 移动鼠标 | 0 | 100 | 100 | 0 |
| 按下并移动 | 1 | 300 | 300 | 300 |
| 保持按下并移动 | 1 | 310 | 310 | 300 |
| 原地松开 | 0 | 310 | 310 | 310 |

第三步两边的导线都是 310，条件版还保留 300。第四步 X 没变，`Mark` 降到 0，条件版才收下 310。

用 `mark.circ` 单独复现第三步。`observe` 把面板输入按名称绑定给 `read()`。

```python
from vibelogisim import Project

with Project.open("mark.circ") as project:
    devices = project.main.peripherals
    mouse = devices.mice.one()
    screen = devices.displays.one()
    drives = {"press": devices.buttons.one(), "left": mouse.x, "top": mouse.y}
    with project.simulate(drives=drives, observe=screen.signals) as sim:
        sim.set(press=1, left=300, top=71)
        sim.set(left=310)
        assert sim.read("X") == 310
        assert sim.received(screen) == {"Mark": "1", "X": "100101100", "Y": "01000111"}
```

这里 `read()` 返回整数，接收值中的九位 `100101100` 表示 300。`received()` 整体为 `None` 表示没有有效接收帧。某项为 `None` 表示该输入未接线。全零位串表示收到了零。

请在下一次动作前取读数，普通样本只保留观察信号。前后接收内容相同时，单凭读数无法判断刷新次数。表达式、颜色和像素要看实际画面。其他设备见[按实例和地址检查 RAM](events.md#按实例和地址检查-ram)。

## 改已有屏幕为实时刷新

用上面生成的 `mark.circ`，只改[刷新规则](../api.md#displayedit)，保留输入和图层，另存到新文件。

```python
from vibelogisim import Project

with Project.open("mark.circ") as project, project.edit() as draft:
    with draft.main.peripherals.displays.one().edit() as drawing:
        drawing["update"] = "live"
    project.apply(draft)
    project.save("live.circ")
```

复测时，把前一段检查中的 `mark.circ` 换成 `live.circ`，断言里的 `"100101100"`（300）换成 `"100110110"`（310）。要恢复原规则，把 `drawing["update"]` 设为 `{"onChange": "Mark"}`。`Mark` 上升和下降都会触发刷新。

## 逐个写入像素或字符

在草稿中取 `io = draft.main.peripherals`。两类显存屏都以 `Addr` 端口定位，依次接入 `Addr`、`Data`、`WE`、`Clk`、`Clr`。

| 屏幕 | 宽 × 高（格） | 每格位数 |
| --- | --- | --- |
| `io.pixel_screen((300, 100))` | 32×32、**64×64**、128×64、128×96 | 1 位黑白、4 位 VGA、**8 位 RGB332**、16 位 RGB565 |
| `io.text_screen((300, 100))` | 32×16、**40×25**、80×25 | **8 位 ASCII**、16 位 ASCII 带 VGA 颜色 |

粗体为默认值，可用 `width`、`height`、`bits` 调整。各实例显存独立。左上角地址为 0，坐标从 0 开始，`(x, y)` 的地址为 `y * width + x`。

下例给 16 位字符屏接上五个输入引脚。`Clr` 为 0、`WE` 为 1 时，在 `Clk` 上升沿把 `0x1E41` 写到地址 41，即第二行第二列。低字节 `0x41` 表示 A，高字节 `0x1E` 指定蓝底黄字。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    screen = c.peripherals.text_screen((300, 100), bits=16)
    for name, pin in screen.signals.items():
        source = c.input(name, (100, pin.location[1]), width=pin.width)
        c.connect(source, pin)
    project.apply(draft)

    screen = project.main.peripherals.displays.one()
    with project.simulate(observe=screen.signals) as sim:
        sim.set(Addr=41, Data=0x1E41, WE=1, Clk=0, Clr=0)
        sim.set(Clk=1)
        assert sim.vram(screen)[41] == 0x1E41
        sim.set(WE=0, Clk=0, Data=0)
        sim.set(Clk=1)
        assert sim.read("Data") == 0
        assert sim.vram(screen)[41] == 0x1E41
        sim.set(Clr=1)
        assert sim.vram(screen)[41] == 0
```

关闭写入后，总线读到 0，显存仍为 `0x1E41`。拉高 `Clr` 立即清屏，复位也会清空显存。用 `sim.vram(screen)` 查存下的值，用 `sim.read("Data")` 查已加入观察的总线。

## 接手已有电路

使用第二条命令生成的 `pad.circ`。下例改按钮标签、反转 Y 轴、更新文字图层，三处修改可以一起撤销。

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
    project.save("edited.circ")
    delivery = project.export("edited.zip")
    print(delivery["entry"])
    copy = delivery["logisim"]
    if copy and copy["status"] == "included":
        print(copy["entry"])
    elif copy:
        print(copy["reason"])
```

文件工程和草稿都可从 `circuit.peripherals` 取 `buttons`、`mice`、`displays`。唯一匹配时用 `.one()`，多个设备按位置或键位筛选。只有外设按钮带键位和自定义外观，`circuit.find("Button")` 也能找到普通按钮。

`project.apply(draft)` 后重新从工程取元件。导出前可以不保存。[导出回执](export.md)会给出可编辑工程入口，能转换时还会附上原版 Logisim-ITA 2.16 副本。条件刷新面板、占用子电路引脚的旧版鼠标、外部电路库中的外设都可能影响转换。请保留整个 `logisim/` 目录，只加载可信的库。

## 接线和输入

在编辑块中取 `devices = draft.main.peripherals`。

- **按钮**用 `devices.button((220, 100), label="标记", key="Space")` 放置，位置是输出端。接线用 `button.out`，在 `drives` 中用 `button`。可设 `width`、`height`、`radius`、`color`、`icon`，用 `button.appearance` 读外观，用 `button.update(key=None)` 取消键位。
- **鼠标**用 `devices.mouse((220, 120), x=(0, 319, 9), y=(0, 179, 8))` 放置，位置是 X 输出。两轴各写起点、终点、位宽，支持反向和负坐标。四个端口为 `mouse.x`、`mouse.y`、`mouse.buttons`、`mouse.valid`。每个实例独立接收输入，不增加子电路引脚。
- **面板**用 `devices.display((440, 100), size=(320, 180), inputs={"Mark": 1, "X": 9, "Y": 8})` 放置，位置是第一路输入。声明顺序决定接线顺序。用 `screen.signals["X"]` 接线或观察。默认实时刷新，传 `update={"onChange": "Mark"}` 则由已声明的输入变化触发。

用 `mouse.attach(screen)` 关联整个屏幕，或传 `region=(左, 上, 宽, 高)` 限定屏幕像素区域。用 `mouse.attach(None)` 恢复独立操作区。

### 调整屏幕位置

`size` 是像素分辨率。要调整电路图上的位置和大小，给 `display()` 传 `screen={"x": 70, "y": -160, "extent": 680}`。也可从 SDK 导入 `ScreenPlacement` 类型。

三个数都用电路坐标。左上角相对第一脚的偏移量 `x`、`y` 各为 −131070 到 131070，长边 `extent` 为 40 到 65535。短边按比例计算，挡住接线端时会自动让开。省略 `screen` 则自动摆放。

## 改画面

完整画面和图片编辑请用文件工程。[桌面一次性快照](desktop.md#一次性连接)只提供获准读取的电路信息。

`screen.drawing` 返回当前画面定义的副本。改一层用 `screen.update_layer(id, ...)`，组内成员也按 ID 查找。批量修改时可直接编辑定义，保留输入的名称、顺序和位宽。

把静态图片 `marker.png` 放在 `pad.circ` 旁。下例把同一张图用作按钮图标和指针，指针只在 `Mark` 为 1 时出现。

```python
from vibelogisim import Project

with Project.open("pad.circ") as project, project.edit() as draft:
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
    project.save("with-icon.circ")
```

退出编辑块时，SDK 按[图层和表达式规则](../../../apps/workbench/src/display/studio/README.md)在本地校验。输入名拼错、位段越界或引用未声明素材时，会指出出错图层，保留原画面。表达式在绘制时才求值，请另看实际效果。

`import_image()` 暂存不超过 16 MiB 的静态 PNG、JPEG 或 WebP，返回工程内相对路径。相同内容共用一份以摘要命名的文件。导入的文件若被外部修改，请恢复原图或重新导入。工程内的已有图片也可直接写相对路径，如 `assets/marker.png`。避免绝对路径、上级目录和符号链接。

保存或[导出](export.md)时只收录实际引用的图片。撤销后可通过重做恢复暂存的素材。同名不同内容的已有文件会阻止写入。
