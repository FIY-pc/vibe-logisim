# 编译并交付自定义 Java 元件

[English](../components.md)

做一个单比特反相器，把显示名称一起打进 JAR。移到另一处后再检查名称和输出。

## 准备工具

- **独立 Python 包**　需要 Python 3.10+ 和 JDK 17+。让 `PATH` 能找到 `java` 和 `javac`，将 `VIBE_LOGISIM_JAR` 设为可信的 Logisim-ITA 2.16 JAR 绝对路径，保留原名和扩展名。编译器也会从 `JAVA_HOME/bin` 查找。2.15 JAR 不能替代编译所需的库。
- **完整桌面包**　自带编译器和 Logisim-ITA 2.16。自备 Python 3.10+。把下文 `vibelogisim` 换成便携版启动脚本 `./vibelogisim` 或 `.\vibelogisim.cmd` 的路径。
- **开发仓**　按[从源码安装](projects.md#从源码安装)准备 JDK 17+ 和 `npm run setup` 缓存，在仓库根目录用 `python sdk/python/vibe.py components`。模块已在搜索路径时，也可用 `python -m vibelogisim.components`。

## 编写元件

建立三个 UTF-8 文件。源码、资源和输出各放一个目录。

### src/demo/InverterLibrary.java

库入口必须是公开的 `Library` 子类，并有公开的无参构造函数。

```java
package demo;

import com.cburch.logisim.tools.AddTool;
import com.cburch.logisim.tools.Library;
import com.cburch.logisim.tools.Tool;
import java.util.Collections;
import java.util.List;

public final class InverterLibrary extends Library {
    private final List<Tool> tools =
        Collections.<Tool>singletonList(new AddTool(new DemoNot()));

    @Override public String getName() { return "DemoLibrary"; }
    @Override public List<Tool> getTools() { return tools; }
}
```

### src/demo/DemoNot.java

左端输入，右端输出。`getResourceAsStream` 从 JAR 读取名称，换工作目录也能找到。

```java
package demo;

import com.cburch.logisim.data.Bounds;
import com.cburch.logisim.instance.*;
import java.io.*;
import java.nio.charset.StandardCharsets;

public final class DemoNot extends InstanceFactory {
    private final String label;

    public DemoNot() {
        super("DemoNot");
        setOffsetBounds(Bounds.create(-40, -15, 40, 30));
        setPorts(new Port[] {
            new Port(-40, 0, Port.INPUT, 1),
            new Port(0, 0, Port.OUTPUT, 1)
        });
        InputStream stream = DemoNot.class.getResourceAsStream("/demo/label.txt");
        if (stream == null) throw new IllegalStateException("Missing demo/label.txt");
        try (BufferedReader in = new BufferedReader(
                new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            label = in.readLine();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Override public String getDisplayName() { return label; }

    @Override public void paintInstance(InstancePainter painter) {
        painter.drawBounds();
        painter.drawPorts();
        painter.getGraphics().drawString("!", painter.getLocation().getX() - 22,
                                         painter.getLocation().getY() + 5);
    }

    @Override public void propagate(InstanceState state) {
        state.setPort(1, state.getPort(0).not(), 1);
    }
}
```

### assets/demo/label.txt

只写一行 `反相器`。打包后位于 JAR 内的 `demo/label.txt`。

## 编译 JAR

在有 `src` 和 `assets` 的目录运行。

```sh
vibelogisim components src --library demo.InverterLibrary --resources assets -o lib/demo.jar
```

也可以用 Python 编译。

```python
from vibelogisim.components import build_jar

jar = build_jar("src", "demo.InverterLibrary", "lib/demo.jar", resources="assets")
```

两种方式都新建 `lib/demo.jar`，在清单中写入 `Library-Class` 为 `demo.InverterLibrary`。重新构建时另取文件名。命令加 `--json` 可取得 `path` 和 `libraryClass`。

- 两个目录都递归收集。跳过点开头的文件和目录，遇到链接中止。源码目录只编译 `.java` 文件。
- 没有资源时省略 `--resources`。资源目录下的普通文件都会按相对路径打包。私有文件、`META-INF`、源码、类文件和依赖 JAR 请放在外面。
- 编译只用本地 JDK 和 Logisim-ITA，关闭注解处理，不执行元件。采用 Java 8 语法和字节码。若调用更新的 Java API，接收端也要有相应版本。

## 加载并验证

**加载 JAR 可能执行 Java 代码。** 先检查源码和依赖，只加载可信的库。

在 Vibe Logisim 中先保存电路，从元件栏选择「添加元件库…」，选择 `lib/demo.jar`，确认来源后点「信任并添加」。在原版 Logisim-ITA 的工程菜单加载 JAR 库。若需指定入口，填写 `demo.InverterLibrary`。将反相器接在输入和输出之间，输入 0 应得 1，输入 1 应得 0。

用 Python 验证时，先备好 `lib/demo.jar`，确保 `main.circ` 和 `demo.zip` 尚不存在。先保存电路，库路径相对电路所在目录解析。清单没有入口时，可给 `add_jar_library` 传 `class_name`。

```python
from vibelogisim import Project

with Project.new() as project:
    project.save("main.circ")
    with project.edit() as draft:
        library = draft.add_jar_library("lib/demo.jar", trust_library=True)
        part = draft.main.place("DemoNot", (180, 100), library=library)
        draft.main.connect(draft.main.input("A", (60, 100)), part[0])
        draft.main.connect(part[1], draft.main.output("Y", (260, 100)))
        with draft.simulate() as run:
            assert [run.set(A=x).read("Y") for x in (0, 1, 0)] == [1, 0, 1]
        project.apply(draft)
    project.save()
    project.export("demo.zip")
```

将 JAR 放在工程内再[导出工程](export.md)。换个目录完整解压，重开电路，核对元件名称和两组输入。要给别人继续开发，另行提供源码和资源。元件用到的外部文件、系统库或网络服务仍需单独准备。
