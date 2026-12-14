# Logisim 原生运行参考

适用于产品支持的 Logisim-ITA 2.16.2.2 和 HUST 20200118 运行文件。其他分支的 CLI 和 Java API 可能不同。此文件是按需参考，不要求采用某条验证路径。

## 已有原生能力

`simulate_circuit` 用真实 Logisim `Pin.setValue` 和 `Propagator.propagate` 运行指定组合输入，每组使用全新状态；`trace_circuit` 用原生时钟推进同一个状态。它们不是 Python/JavaScript 逻辑替身，运行的是请求所指修订的文件内容。`expected` 来自调用方，只比较指定案例，不证明未覆盖行为。

要核对实际使用的运行文件，可将 `sha256sum path/to/runtime.jar` 的结果与 `runtime.runtimeJarSha256` 比较。文件可以是 `.jar` 或含 Java 类的课程 `.exe`。独立检查仍应自行确定期望、覆盖案例，并按需另写脚本。

## 核对时钟与写入顺序

跨修订重跑检查时，用 `outputPins: ["Q"]` 按当前电路唯一的输出引脚标签取值，检查 `resolvedOutputPins` 的元件、端口与位宽。内部信号仍可用 `watches`。修改电路后重新查元件 id，原位置可能已换元件。`watches` 的 `name` 只给结果命名。两种方式可合用，名称要分开，合计最多 24 个观察点。

可给出 `expected: [{tick: 0, values: {Q: 0}}, {tick: 4, values: {Q: 2}}]`，按要求独立推导预期值。每个要查的 tick 一行，只填 `outputPins` 中标签及其位宽容许的无符号数。改完后连同原来正确的行为一起重查。即使 `rowLimit: 1`，`checks` 也核对整个请求中的指定点，返回通过、失败和未到达点数，以及最早 8 个问题。未知值算失败，未跑完时状态为 `incomplete`。`completed` 只说明仿真跑完，`checks.status: "passed"` 只说明所查点符合预期。

只按标签驱动输入时，完整检查会给出 `checks.id`。在本次会话里改完同一文档的同一电路，用 `{recheck: "<checks.id>"}` 原样复查。可另给 path、circuit 和分页参数，默认只显示一行。看 `checks.comparison` 中的 retained、fixed、regressed、stillFailing，优先查 `firstRegression`。通过总数增加也可能丢掉原有行为。原调用与结果必须还在，不能换引脚接口或运行时。复查不带内部观察点。有按钮或程序装入的轨迹需重新定位并单独运行。检查的数值用 JSON 整数。

摘要里没留下编号时，用 `{listChecks: true}` 取本会话同一文档、同一电路的 `previousChecks`，每页最多八条，最近的在前。根据条目的原修订、通过点数和文件摘要确认要复查哪次。列表只提供历史信息，仍要用 `recheck` 实跑。有歧义时重新检查，说明无法确认和之前相比有何变化。

工程文件夹里可让脚本按规格生成 UTF-8 JSON 检查文件（最多 1 MiB），再调用 `{traceFile: "checks.json"}`。文件内必须有 ticks、outputPins 和 expected，可另给 inputs、inputClocks、inputEvents。目标文档、电路和分页只在调用时提供。回执中的 `checks.fileSha256` 对应文件原始字节。复查会重读原文件，连换行改动也会拒绝比较。单电路模式请直接填检查参数。

外部时钟引脚从低电平起步时，在 `trace_circuit` 中用 `inputs: {CLK: 0}` 和 `inputClocks: [{name: "CLK", firstRiseTick: 2, cycles: 2}]`。补齐其余输入和观察点，设 `ticks: 5`。默认高、低各一拍，tick 2、4 上升，3、5 下降。可用 `highTicks`、`lowTicks` 调脉宽，最后一次下降沿必须落在范围内。省略这对新参数会沿用旧窗口，`firstTick` 重复初值，低起始可能少一次上升沿。

把写使能和数据提前一拍设好，观察时钟、输入和写后读回。每个 tick 依次处理自动时钟、手写输入和按钮，各组按声明顺序逐项传播，最后采样一次。要指定同拍先后，可将数据和时钟一起按顺序写入 `inputEvents`，此时不要再给同一引脚配置自动时钟。

`stimulus.clocks` 汇总到 `throughTick` 为止送出的首沿和沿数，`firstSameTick` 定位第一次同拍多事件，`sameTickEvents` 列出当前页的同拍顺序。工具送出的刺激与端口实测分开核对。即使 `completed` 为真，同一行显示的新数据也可能是在上升沿之后才送到的。

## 脚本生成的大批量输入

Windows 的 `exec_command` 使用 PowerShell 5.1，工作目录就是工程文件夹。应用附带 Node.js，可写 `generate.mjs` 后用 `node ./generate.mjs` 批量生成、分析或修改文件；无需额外安装 Python。打包版本还提供 `java`，运行资源在 `$env:VIBE_RUNTIME`，参考文档在 `$env:VIBE_CIRCUIT_REFERENCE`。PowerShell 5.1 的文件命令在带方括号的目录下应使用绝对路径，例如 `Get-Content -LiteralPath (Join-Path $env:VIBE_PROJECT_ROOT 'checks/inputs.json') -Raw`；Node 脚本可正常使用工程相对路径。Windows Java classpath 用 `;` 分隔，PowerShell 中含空格的路径用引号、执行路径用 `&`。

`simulate_circuit` 每次接受 1 至 1,024 组输入，可用 `vectors` 直接传入，或用 `vectorsFile` 指定相对于项目文件夹的 JSON 文件。两种方式的上限相同，超过上限时分批调用。文件内容与 `vectors` 的数组格式相同。

```json
[{"inputs":{"A":0,"B":1},"expected":{"Y":1}}]
```

例如，用脚本生成上面的数组并保存到 `checks/inputs.json`，再调用 `simulate_circuit({circuit:"实际电路名", vectorsFile:"checks/inputs.json"})`。

结果包含 `passed`、`failed`、`unchecked` 三项计数，`rows` 按输入顺序列出每组结果。输出与指定的 `expected` 不符或电路振荡时记为 `failed`。未指定预期且未振荡的行记为 `unchecked`。如果只看到预览，可按预览给出的路径读取完整结果。

## CLI 的实际含义

- `java -jar runtime.jar -help` / `-version` 会输出帮助/版本，但这两种支持的运行文件返回 **255**。不能仅凭退出码把它算作 API 调用错误。
- `-tty table circuit.circ` 输出随仿真推进的值，并不会自动枚举输入引脚的所有组合。没有结束条件时可能持续运行。需要这种时序输出时自行设置有界运行；不要把等待退出当作组合真值表检查。
- 无窗口 Java 检查使用 `-Djava.awt.headless=true`。`Project` 会启动后台线程，正常返回 `main`，甚至主线程抛异常，都不保证 JVM 退出；一次性命令应在统一成功/失败出口调用 `System.exit(code)`。

## 独立组合检查的最小 Java 入口

以下可保存为临时目录中的 `PinCheck.java`，按任务修改或复用。它接受 `.circ`、电路名称和全部输入的 `label=value`，输出原生位串；不会生成期望或将未知位当成零。有状态电路应另行设计时钟/复位/采样过程。

```java
import java.io.File;
import java.util.*;
import com.cburch.logisim.file.*;
import com.cburch.logisim.proj.Project;
import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.*;
import com.cburch.logisim.instance.*;
import com.cburch.logisim.std.wiring.Pin;

public final class PinCheck {
    public static void main(String[] args) {
        int exit = 1;
        try {
            Loader loader = new Loader(null) {
                @Override public void showError(String message) { throw new IllegalStateException(message); }
            };
            LogisimFile file = loader.openLogisimFile(new File(args[0]));
            Circuit circuit = file.getCircuit(args[1]);
            if (circuit == null) throw new IllegalArgumentException("Unknown circuit");
            Map<String, Long> values = new HashMap<>();
            for (int i = 2; i < args.length; i++) {
                String[] pair = args[i].split("=", 2);
                if (values.put(pair[0], Long.parseUnsignedLong(pair[1])) != null)
                    throw new IllegalArgumentException("Duplicate input");
            }
            CircuitState state = new CircuitState(new Project(file), circuit);
            Map<String, Component> outputs = new TreeMap<>();
            Set<String> labels = new HashSet<>();
            for (Component c : circuit.getNonWires()) {
                if (!(c.getFactory() instanceof Pin)) continue;
                String label = c.getAttributeSet().getValue(StdAttr.LABEL);
                if (label.isEmpty() || !labels.add(label)) throw new IllegalArgumentException("Pins need unique labels");
                if (!Pin.FACTORY.isInputPin(Instance.getInstanceFor(c))) { outputs.put(label, c); continue; }
                Long value = values.remove(label);
                BitWidth width = c.getAttributeSet().getValue(StdAttr.WIDTH);
                if (value == null || width.getWidth() > 32 || Long.compareUnsigned(value, 1L << width.getWidth()) >= 0)
                    throw new IllegalArgumentException("Missing or out-of-range input: " + label);
                Pin.FACTORY.setValue(state.getInstanceState(c), Value.createKnown(width, value.intValue()));
            }
            if (!values.isEmpty()) throw new IllegalArgumentException("Unknown inputs: " + values.keySet());
            state.getPropagator().propagate();
            if (state.getPropagator().isOscillating()) throw new IllegalStateException("Oscillating circuit");
            for (Map.Entry<String, Component> out : outputs.entrySet())
                System.out.println(out.getKey() + "=" + Pin.FACTORY.getValue(state.getInstanceState(out.getValue())).toDisplayString(2));
            exit = 0;
        } catch (Throwable error) { error.printStackTrace(System.err); }
        System.exit(exit);
    }
}
```

编译与执行示例（替换实际路径和引脚标签）：

```sh
javac -encoding UTF-8 -cp runtime.jar -d /tmp/pin-check /tmp/PinCheck.java
java -Djava.awt.headless=true -cp runtime.jar:/tmp/pin-check PinCheck circuit.circ main A=1 B=0
```

关键 API 是 `StdAttr.LABEL`（不是 `Pin.ATTR_LABEL`）和 `Instance.getInstanceFor(component)`（不能将 Component 强转成 Instance）。比较结果时保留 `x`、`E` 等未知/错误状态。例子只展示顶层 Pin 传播；子电路观察、按钮、ROM 激励和时序采样可参考原生工具，也可按自己的任务编写验证器。
