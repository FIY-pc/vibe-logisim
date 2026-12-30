# 把自定义元件打成一个 JAR

下面做一个单比特反相器。元件由两份 Java 源码和一份文字资源组成。完成后把 JAR 移到另一台机器，元件仍能读到自己的文字。

在工程里建以下三个 UTF-8 文件。保持源码、资源和输出目录分开。

`src/demo/InverterLibrary.java` 是库入口。它必须是可公开访问的 `Library` 子类，有公开的无参构造函数。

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

`src/demo/DemoNot.java` 定义元件。左端是输入，右端是输出。元件通过 `getResourceAsStream` 读取一起打包的文字，工作目录改变后也能找到。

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

`assets/demo/label.txt` 只写一行 `反相器`。打包后它在 JAR 内的位置是 `demo/label.txt`。

## 编译

在有 `src` 和 `assets` 的目录执行以下命令。使用便携版时把开头的 `vibelogisim` 换成随包启动脚本的路径，Windows 使用 `vibelogisim.cmd`。需要 Python 3.10 或更高版本，完整桌面包自带编译器和 Logisim-ITA 2.16。

```sh
vibelogisim components src --library demo.InverterLibrary --resources assets -o lib/demo.jar
```

直接导入 SDK 时也可以这样写。

```python
from vibelogisim.components import build_jar

jar = build_jar("src", "demo.InverterLibrary", "lib/demo.jar", resources="assets")
```

两种方式都新建 `lib/demo.jar`，并在清单的 `Library-Class` 写入 `demo.InverterLibrary`。重新构建时另取文件名，已有文件会保留。命令加 `--json` 可以取得 `path` 和 `libraryClass`。

- 源码目录只编译 `.java` 文件。源码和资源分别递归收集，略过以点开头的文件和目录。遇到链接会中止。
- 没有资源可省略 `--resources`。指定目录下的普通资源都会进入 JAR，请只放准备交付的文件。保留相对路径，清单、其他类文件、源码及依赖 JAR 请留在资源目录外。
- 编译只用本地 JDK 与 Logisim-ITA，关闭注解处理，不运行元件。采用 Java 8 语法和字节码。如果调用了更新的 Java API，接收端也需要对应版本的 Java。
- 使用开发仓时，先准备 JDK 17 或更高版本以及 `npm run setup` 缓存，再用 `python sdk/python/vibe.py components`。若 SDK 已在 Python 模块路径中，也可用 `python -m vibelogisim.components`。

## 加载和交付

加载 JAR 时会执行库里的 Java 代码。请先检查源码，只加载可信的库。在 Vibe Logisim 中保存电路后，到元件栏选择「添加元件库…」，选择生成的 JAR，确认来源后点击「信任并添加」。

在原版 Logisim-ITA 的工程菜单加载 JAR 库，选择 `lib/demo.jar`。如果需要指定入口，填写 `demo.InverterLibrary`。把反相器接在输入和输出之间，输入 0 应读到 1，输入 1 应读到 0。

也可以用 SDK 实际接线并验证。先在空目录中准备好上面的 `lib/demo.jar`，用下列脚本新建 `main.circ`。元件库的相对路径以电路文件所在目录为准。若库的清单没有声明入口，可在 `add_jar_library` 中补充 `class_name`。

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

把 JAR 放在工程内，再[导出工程](export.md)。换个目录解压后重新打开电路，检查元件名称和两组输入。保留源码和资源供后续修改，若需要交给他人继续开发，请一并另行提供。元件自己读取的外部文件、系统库或网络服务依然需要单独准备。
