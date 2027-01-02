# 在 Codex 中连接 Vibe Logisim

如果你平时在 **Codex 桌面端**或 **Codex CLI** 里写代码，可以直接把正在打开的 Vibe Logisim 电路接进已有对话，让 Codex 读取选区、查实时信号并提交可撤销的改动（需要本机 Python 3.10+）。

> 如果只是想在工作台侧栏里直接对话，打开右上角「助手」即可，不需要额外配置（见 [README](../../README.md#在画布旁对话)）。

## 1. 开启连接

1. 在 Vibe Logisim 中打开你的电路，点右上角 **助手 → 助手设置 → Codex**。
2. 打开 **「允许 Codex 查看和编辑已打开的电路」**。
3. 回到 Codex 对话：
   - **Codex 桌面端**：输入 `@` 选择 **Vibe Logisim**；
   - **Codex CLI**：输入 `$vibe-logisim`。
   （如果列表没立刻刷新，重启一次 Codex 客户端即可。）

## 2. 常用用法

- **圈出元件或导线发给 Codex**：在画布上选中任意元件/导线，按 `Ctrl+C`（macOS 用 `⌘C`）再粘贴进 Codex 对话框，即可带上元件标签和当前信号读数提问，例如：
  > 为什么〔主图 › 第一位 · Cout = 0 · VL#c0ffee123abc〕和〔主图 › 第二位 · Cout = 0 · VL#1ac2f205823f〕现在一样？换一个输入能让它们不同吗？
- **引用某次历史改动**：在右上角「改动」面板里选中对应记录并复制，粘贴到 Codex 即可指明要回退或调整哪一步。
- **让 Codex 在画布上指给你看**：直接说「把出问题的接线在工作台里标出来」，或在回复中点击 [回到工作台的链接](../../sdk/python/desktop.md#让读者回到图中) 定位对应导线和端口。

## 3. 关闭连接与排查

- **关闭**：回到 **助手 → 助手设置 → Codex** 关闭开关即可，不会影响已有对话记录或工作台侧栏对话。
- **找不到电路**：确认目标 `.circ` 已在 Vibe Logisim 窗口中打开，且「电路访问」开关处于开启状态；原地升级后如看到「更新集成」，点击更新即可。
- **遇到 `ACCESS_DENIED`**：表示当前脚本进程没有访问工作台的权限，只需在 Codex 请求授权时按需批准，无需反复开关设置。
- **安全说明**：电路访问开启后，同一本机用户下可访问 Codex 技能目录的程序均可连接当前窗口，建议仅在信任的环境开启。

## 进阶：仅命令行安装离线文件技能

如果只需让 Codex 读写磁盘上的 `.circ` 文件（不连接桌面窗口），可直接安装无 GUI 的 Python 包 `pip install vibelogisim`，或在便携版根目录运行技能安装脚本：

```sh
# Linux
python3 -I -B -S resources/workbench/plugins/codex/install.py

# Windows PowerShell
py -3 -I -B -S .\resources\workbench\plugins\codex\install.py
```

附加 `--status` 可查看状态，`--remove` 可卸载。
