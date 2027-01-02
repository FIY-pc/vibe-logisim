# Build and share a custom Java component

[中文](zh/components.md)

Build a one-bit inverter, package its display name in the same JAR, then test the circuit in another directory. The receiver can move the project without losing the label.

## Prepare the tools

- **Installed Python package** — Use Python 3.10+ and JDK 17+. Put `java` and `javac` on `PATH` and set `VIBE_LOGISIM_JAR` to the absolute path of a trusted Logisim-ITA 2.16 JAR. Keep the original filename and extension. The compiler search also checks `JAVA_HOME/bin`. A 2.15 JAR cannot serve as the compiler's library.
- **Full desktop package** — The portable launcher includes access to a compiler and Logisim-ITA 2.16. Use your own Python 3.10+ and replace `vibelogisim` below with the path to `./vibelogisim` or `.\vibelogisim.cmd`.
- **Source checkout** — Prepare JDK 17+ and the `npm run setup` cache as described in [Install from source](projects.md#install-from-source). Run `python sdk/python/vibe.py components` from the repository root. When the module is on your Python path, `python -m vibelogisim.components` also works.

## Write the component

Create these three UTF-8 files. Keep sources, resources and output in separate directories.

### src/demo/InverterLibrary.java

The library entry point must be a public subclass of `Library` with a public no-argument constructor.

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

The input is on the left and the output is on the right. `getResourceAsStream` reads the label from the JAR regardless of the working directory.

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

Write `Inverter` on one line. The file will appear in the JAR as `demo/label.txt`.

## Compile the JAR

Run this from the directory containing `src` and `assets`.

```sh
vibelogisim components src --library demo.InverterLibrary --resources assets -o lib/demo.jar
```

Or build it in Python.

```python
from vibelogisim.components import build_jar

jar = build_jar("src", "demo.InverterLibrary", "lib/demo.jar", resources="assets")
```

Both create `lib/demo.jar` with `Library-Class` set to `demo.InverterLibrary` in the manifest. Use a new filename for each build. The CLI's `--json` output includes `path` and `libraryClass`.

- The builder walks both trees recursively, skips names starting with a dot and rejects links. Only `.java` files in the source tree are compiled.
- Omit `--resources` if you have no assets. Every regular resource is packaged at its relative path. Keep private files, `META-INF`, source files, compiled classes and dependency JARs out of this directory.
- Compilation uses the local JDK and Logisim-ITA with annotation processing disabled. It never runs the component. The compiler targets Java 8 syntax and bytecode. Calling a newer Java API requires that API on the receiving machine too.

## Load and test the library

**Loading a JAR can execute Java code.** Review the source and dependencies before trusting a library.

In Vibe Logisim, save the circuit first. Use the component sidebar to add a library, select `lib/demo.jar` and confirm trust. In Logisim-ITA, load a JAR library from the Project menu. Enter `demo.InverterLibrary` if asked. Wire the inverter between an input and an output. Input 0 should give 1 and input 1 should give 0.

To test in Python, start with the JAR in `lib/` and unused names for `main.circ` and `demo.zip`. Save the circuit first so that the relative library path resolves from its directory. If the manifest lacks an entry point, pass `class_name` to `add_jar_library`.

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

Keep the JAR inside the project when you [export](export.md). Extract the entire ZIP elsewhere, reopen the circuit and check the component name and both input values. For further development, share the sources and assets separately. Any external files, system libraries or network services used by the component still need to be available at the destination.
