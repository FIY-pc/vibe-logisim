# 仿真性能对照

在同一份完整版 Vibe Logisim 上，用相同的电路和输入分别跑高速引擎与原版 Logisim。可以先生成电路自己打开，也可以直接跑对照。所有电路由这里的 Python 程序生成。

## 先试一次

需要 Python 3.10 或以上。在仓库根目录运行，`--app` 指向包含桌面程序、SDK 和原版兼容包的解压目录。脚本使用包内的 SDK 和 Java，不需要 API 密钥。

```sh
python3 benchmarks/run.py --app ./Vibe-Logisim-linux-x64 --quick
```

Windows PowerShell 下可用以下命令运行无界面检查。

```powershell
py -3 benchmarks/run.py --app .\Vibe-Logisim-win32-x64 --quick
```

`--quick` 检查执行路径和结果，不给出性能倍数。只想打开电路时，运行 `python3 benchmarks/run.py --generate --suite all`。打开生成的 `desktop.circ`，启动仿真，切到「交互」并开启时钟，按空格就能看到点阵滚动。可以先调高时钟上限。试试在下一次启动前改变 MODE。

## 先量同一个程序会差多少

在同一台机器、同一供电模式下先跑一次短检查。每次都用同一个高速引擎和默认的 16 位 CPU 电路。第一轮预热，接下来六轮各开一个新进程并核对终局。无需显示器。可以在正式对照结束后用另一个目录再跑一次，观察机器在这段时间内是否变快或变慢。

```sh
python3 benchmarks/stability.py --app ./Vibe-Logisim-linux-x64 --out benchmarks/results/before
python3 benchmarks/stability.py benchmarks/results/before
```

输出包括相对中位绝对偏差（MAD）、后三次相对前三次的中位耗时变化、相邻同引擎试次的最大差距（较慢耗时除以较快耗时再减一）。若同一个程序的波动就与目标改善相当，先检查后台负载、电源模式和散热，再判断小幅改进。短检查只反映当时这项工作，不代表其他引擎或长任务也稳定。

若想单独检验加长任务是否有用，可给短检查加上 `--scale 128`。它会在同一批完整试次中列出多个累计拍数的耗时和波动，只运行高速侧，不产生新旧引擎对比倍数。各区间共享前面的工作，不能视作独立重复。

## 跑对照

```sh
python3 benchmarks/run.py --app ./Vibe-Logisim-linux-x64 --out benchmarks/results/local
python3 benchmarks/report.py benchmarks/results/local
python3 benchmarks/stability.py benchmarks/results/local
```

最后一条命令检查正式对照的重复性。两对交界时会连续跑两次同一个引擎，如「高速、原版」接「原版、高速」。脚本比较这两次的耗时，还会把两种先后顺序各自的配对中位比相减，取绝对值后除以整体配对中位比。两类观察都不增加试次，也不排除慢样本。

默认跑 CPU 和 Cache 两项。每项通常需要数分钟或更久，第一对完成后会按本机速度估算剩余时间。尽量保持供电和后台负载稳定。用 `--suite cpu`、`--suite cache` 或 `--suite desktop` 单跑一项，用 `--suite all` 跑全部。每次使用新目录，省略 `--out` 会按 UTC 时间在 `benchmarks/results/` 下创建。可加 `--build` 记录包版本或提交。

| 项目 | 默认工作量 | 计时区间 |
| --- | --- | --- |
| [CPU](workloads/cpu.py) | 16 位单周期 CPU，32,768 次 OUT，197,893 tick | SDK 从 T0 推进到 HALT，含调用和返回，不画图 |
| [Cache](workloads/cache.py) | 64 行直接映射、8,192 字后备 ROM，131,072 次读，412,575 tick | SDK 从冷缓存 T0 推进到最后一次读完成，不画图 |
| [桌面](desktop_linux.py) | 同一 CPU，16,384 次 OUT，98,949 tick，目标 8,192 tick/s | 注入空格到首次采到完成灯亮且 16×16 点阵全对的画面 |

一拍是时钟的半个周期。桌面耗时包含按键、时钟限速、仿真、绘制和取样。即使算得再快，默认桌面程序受目标频率限制也要约 12 秒。无界面数据反映批量推进的速度，不能用来推算画面帧率。

### 在 Windows 上复测主线便携包

在 Actions 中选择当前 `main` 分支，先手动运行 [Workbench](../.github/workflows/native-workbench.yml)。成功后手动运行 [Windows package benchmarks](../.github/workflows/windows-benchmarks.yml)，填入这次 Workbench 手动构建的编号（地址中 `/actions/runs/` 后的数字）。选择含 Windows 包且尚未过期的构建。工作流检查提交和文件摘要，解压便携 ZIP，使用包内的程序、SDK 和 Java 做 CPU 与 Cache 的 6 对对照，前后各做一次同引擎短测。

下载 `measurements-win32-x64`，解压后在相同版本的仓库里把 `measurements/paired` 目录交给 `report.py` 和 `stability.py` 复核。`measurements/before` 和 `measurements/after` 供 `stability.py` 读取。托管 Windows 运行器的数据只代表这次机器上的无界面性能。

### Linux 桌面

需要 Xvfb、xvfb-run、xauth、xdotool、dbus-run-session、AT-SPI 服务和带 GDK 3、AT-SPI 2 绑定的 PyGObject。请使用能导入这些绑定的系统 Python。脚本按中文界面定位控件，在独立 X11 显示、独立会话总线和临时用户目录下运行桌面程序，使用软件渲染。暂未提供 Windows 或 macOS 窗口驱动。

```sh
python3 benchmarks/run.py --app ./Vibe-Logisim-linux-x64 --suite desktop
```

每次打开新窗口。高速一侧保留默认自动选择，原版一侧在临时配置中指定原版。脚本检查实际引擎和时钟上限，等空白屏稳定后发键，以约 30 Hz 读取屏幕内的灯和每个点阵单元中心。完成图案会提前重复，必须同时看到 DONE。暂停后再检查显示和实际引擎。报告保留最后一次采样间隔以及每个引擎最后一张终局截图。间隔是观察精度的线索，结果不扣除这段时间。

### 测量和读数

- 先分别在高速、原版、自动下检查两套输入。CPU 逐次核对 OUT、寄存器、显示和停止位置。Cache 独立推演各行标签和数据，抽查命中、缺失、回填与 RAM。计时样本另按公式核对终局，任何一方出错都不报成绩。
- 每项先跑一对不计分的完整预热，再做 6 对独立测量。交替改变先跑哪一方，每个样本开新进程。无界面试次在同一进程预跑至多 32,768 拍，再复位并检查初始状态。加载、预热和复位耗时单列。两边每批最多 8,192 拍，在终点前一拍确认尚未完成，再推进最后一拍，检查结果可保持。
- 先看每方耗时中位数、最小值、最大值和相对中位绝对偏差（MAD 除以中位数）。倍数取原版耗时中位数除以高速耗时中位数。另列逐对相除的范围、相对 MAD、两种先后顺序各自的中位数。所有计分样本都保留。离散度大或顺序差异明显时，应先检查负载和温度。
- 无界面试次在原有批次边界记下从 T0 起的累计耗时，用于比较长短区间的波动。前缀来自同一轮，不能算作额外样本。通过 `--scale N` 改变程序循环或访问次数，电路规模保持不变。默认 CPU、Cache、桌面依次为 16、32、8。通过 `--pairs N` 增加独立重复次数，N 为至少 6 的偶数。
- `results.json` 包含系统、CPU、程序与适配器指纹、工作负载、检查记录和各轮原始数据。复算时检查电路文件、样本顺序、引擎、结果和汇总。异常退出会保留已写入的数据。墙钟和单调钟显著偏离会中止。
- 每次启动进程前和退出后都读取供电来源。Linux 还读取允许调度的 CPU 的能效偏好（EPP），Windows 读取节电标志。任一可观测值在同一项目内发生变化，即使只出现在预热对，也不汇总倍数。读取不到的值显示为 `unknown`。这些快照无法检测两次读取之间切换后又恢复的情况，也不保证频率恒定。如 Linux 提供处理器封装的热限制事件计数，`stability.py` 还会提示计分期间（含启动）该计数是否增长。它只读取首个可用逻辑核所在封装的计数，其他进程也可能触发事件。
- 比较小幅优化时，使用相同硬件、同一电源策略和可重复的空闲时段。记录是否独占、核心范围和正在运行的其他负载。容器有助于固定依赖，仍需关注宿主机负载。不同平台的实测应分开列出。

无需安装应用即可运行生成器和统计测试。

```sh
python3 -B -m unittest discover -s benchmarks/tests -t benchmarks
```
