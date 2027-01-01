package com.cburch.logisim.file;

import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.*;
import com.cburch.logisim.data.*;
import com.cburch.logisim.instance.*;
import com.cburch.logisim.proj.Project;
import com.cburch.logisim.std.wiring.Pin;
import com.cburch.logisim.std.wiring.Clock;
import com.cburch.logisim.std.memory.StudioMemory;
import java.io.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.awt.event.MouseEvent;
import javax.xml.parsers.*;
import javax.xml.transform.*;
import javax.xml.transform.dom.DOMSource;
import javax.xml.transform.stream.StreamResult;
import org.w3c.dom.*;

/** One document session and clock, retained across bounded stdin commands. */
public final class CircuitSession {
    private final LogisimFile file;
    // The launching root owns the panel. Disconnected circuits get their
    // own state on first display, retained until reset without their own clocks.
    private final Circuit circuit;
    private final Map<Circuit, CircuitState> roots = new IdentityHashMap<>();
    private final Set<CircuitState> active = new LinkedHashSet<>();
    // A manual poke can mark a component dirty before any event is
    // scheduled. Keep that fact even when the view is temporarily detached.
    private final Set<CircuitState> dirty = Collections.newSetFromMap(new IdentityHashMap<>());
    private final Project project;
    private CircuitState state;
    private final CircuitSessionView view;
    private final Map<String, Component> rootComponents;
    private final DisplayReceivers displays;
    private Peripheral peripheral;
    private long peripheralGeneration;
    // Explicit frame stepping uses the same clock thread, lock and trace.
    private int ticksLeft;
    private boolean limitReached;
    private long ticks;
    private Element memoryRequest;
    private final CircuitTrace trace = new CircuitTrace();
    private CircuitSessionView traceView;
    private boolean running, automatic = true, pending;
    private double frequency, actualFrequency;
    private long version, commandSequence, nextTick, rateStart = System.nanoTime();
    // Compared with version under the session lock. Only the first tick
    // since a sample needs to wake the frame thread.
    private long rendered = -1;
    // The window restores root stimuli from sampled inputs after an edit.
    // A child can have identical component IDs, but cannot supply this state.
    private boolean rootInputPending;
    // The command thread sets this before it acquires the circuit lock.
    private volatile boolean commandWaiting;
    private int rateTicks;
    private String failure, failureCode;
    // Buttons pressed through this session, in the state that holds them. They are
    // released before the view changes, while their component IDs still resolve.
    private final Map<Component, CircuitState> held = new LinkedHashMap<>();
    // Only direct canvas gestures end on navigation. Panel drives stay on
    // the launching root even while a different instance is being viewed.
    private final Set<MouseSource> pointers = new LinkedHashSet<>();
    private final Camera primary;
    private Camera mirror;

    private CircuitSession(LogisimFile file, Element init) {
        this(file, init, null);
    }

    private CircuitSession(LogisimFile file, Element init, Project isolated) {
        this.file = file;
        circuit = file.getCircuit(init.getAttribute("circuit"));
        if (circuit == null) throw new SessionError("UNKNOWN_CIRCUIT", "Unknown circuit");
        if (isolated == null) MouseSource.install(file, init, null);
        displays = new DisplayReceivers(file, init, null);
        project = isolated == null ? new Project(file) : isolated;
        view = new CircuitSessionView(circuit, init);
        primary = new Camera(view);
        rootComponents = view.components;
        reset(init);
        // Resolve only after root inputs and clock phases have settled.
        Element restored = (Element) init.getElementsByTagName("view").item(0);
        if (restored != null) navigate(restored, false);
        Element second = (Element) init.getElementsByTagName("mirror").item(0);
        if (second != null) navigate(second, true);
        Element waveform = (Element) init.getElementsByTagName("resumeTrace").item(0);
        if (waveform != null) {
            Element owner = (Element) init.getElementsByTagName("traceView").item(0);
            CircuitSessionView source = owner == null ? view.snapshot() : view.mirror(owner, state);
            trace.restore(waveform, source.components, ticks);
            if (!waveform.getAttribute("signals").isEmpty()) traceView = source;
        }
        // The clock the run starts with, so no command has to set it before the first frame.
        setFrequency(init.getAttribute("frequency"));
    }

    private record SamplePin(Component component, int stride, int radix) {}

    private static int commonPeriod(int a, int b) {
        for (int period = a; period <= 32; period += a)
            if (period % b == 0) return period;
        throw new IllegalArgumentException("时钟周期超出加速范围");
    }

    private static int clockPeriod(Component clock) {
        AttributeSet attrs = clock.getAttributeSet();
        int low = attrs.getValue(Clock.ATTR_LOW), high = attrs.getValue(Clock.ATTR_HIGH);
        if (low < 1 || high < 1 || low > 32 || high > 32)
            throw new IllegalArgumentException("无法确认时钟周期");
        return low + high;
    }

    /**
     * Record the original symbols and every native port of a root without
     * storage. First record any restored stimuli, then sweep each independent
     * region in parallel. Phase varies fastest, then pins in sorted id order.
     * No session threads, retained document, or user files are involved.
     */
    static byte[] inputPictures(LoadedProject snapshot, Element init, NodeList views,
                                String digest, DocumentBuilder parser) throws Exception {
        CircuitSession session = new CircuitSession(snapshot.file, init, snapshot.project());
        try {
            Map<String, Component> pins = new TreeMap<>();
            Map<String, Integer> periods = new HashMap<>();
            int cycle = 1;
            for (var entry : session.view.components.entrySet()) {
                Component c = entry.getValue();
                if (c.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(c)))
                    pins.put(entry.getKey(), c);
                if (c.getFactory() instanceof Clock) {
                    int period = clockPeriod(c);
                    periods.put(entry.getKey(), period);
                    cycle = commonPeriod(cycle, period);
                }
            }
            int size = session.view.components.size();
            if (!session.automatic || (pins.isEmpty() && periods.isEmpty()) || size > 4096)
                throw new IllegalArgumentException("输入组合超出加速范围");
            // Keep a small root as one unit, including unrelated loose wires.
            int total = 1;
            if (pins.size() <= 4) {
                for (Component pin : pins.values())
                    total *= pin.getAttributeSet().getValue(Pin.ATTR_TRISTATE) ? 3 : 2;
            }
            Map<String, Integer> groups = cycle > 1 || pins.size() > 4 || total * size > 512
                ? new HashMap<>() : null;
            byte[] nets = CircuitNetlist.inputs(snapshot.file, snapshot.ids, init.getAttribute("circuit"), digest, groups);
            Map<Integer, Integer> counts = new HashMap<>(), products = new HashMap<>();
            List<SamplePin> inputs = new ArrayList<>();
            int combinations = 1;
            for (var entry : periods.entrySet()) {
                int period = products.merge(groups.get(entry.getKey()), entry.getValue(), CircuitSession::commonPeriod);
                // Observe a second cycle, even when there are no pins.
                combinations = Math.max(combinations, 2 * period);
            }
            for (var entry : pins.entrySet()) {
                Component pin = entry.getValue();
                int group = groups == null ? 0 : groups.get(entry.getKey());
                if (counts.merge(group, 1, Integer::sum) > 4)
                    throw new IllegalArgumentException("同一组的输入过多");
                int stride = products.getOrDefault(group, 1);
                int radix = pin.getAttributeSet().getValue(Pin.ATTR_TRISTATE) ? 3 : 2;
                inputs.add(new SamplePin(pin, stride, radix));
                products.put(group, stride * radix);
                combinations = Math.max(combinations, stride * radix);
            }
            if (groups != null) {
                Map<Integer, Integer> sizes = new HashMap<>();
                for (int group : groups.values())
                    if (sizes.merge(group, 1, Integer::sum) * products.getOrDefault(group, 1) > 512)
                        throw new IllegalArgumentException("单组输入画面超出加速范围");
            }
            // Each assignment propagates through every occurrence of a
            // subcircuit, including the ones not currently displayed.
            int work = init.hasAttribute("expandedSize")
                ? Math.max(size, Integer.parseInt(init.getAttribute("expandedSize"))) : size;
            if (work > 12288 / combinations)
                throw new IllegalArgumentException("输入画面超出加速范围");
            // Reset discards the stimuli restored after an edit. Leave
            // reset to the original runtime if this extra picture would
            // push a previously eligible circuit over the work limit.
            boolean sampleReset = init.hasAttribute("resetPicture") && work <= 12288 / (combinations + 1);
            int passes = combinations + (sampleReset ? 1 : 0);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            out.write(nets);
            CircuitPaint paint = new CircuitPaint();
            String[] levels = {"0", "1", "x"};
            for (int index = -1; index < passes; index++) {
                if (index == combinations) session.reset(null);
                else if (index >= 0) {
                    for (SamplePin pin : inputs)
                        session.drivePin(session.state, pin.component, levels[index / pin.stride % pin.radix]);
                    session.settle();
                    if (cycle > 1 && index > 0) session.tick();
                }
                session.writePicture(out, paint, parser);
                for (int n = 0; n < views.getLength(); n++) {
                    session.view.navigate((Element) views.item(n), session.state, () -> {});
                    session.writePicture(out, paint, parser);
                }
                if (views.getLength() > 0) session.view.navigate(init, session.state, () -> {});
            }
            return out.toByteArray();
        } finally {
            CircuitWorkbench.releaseState(session.state);
        }
    }

    private void writePicture(ByteArrayOutputStream out, CircuitPaint paint,
                              DocumentBuilder parser) throws Exception {
        primary.sentGeneration = -1;
        Document frame = parser.newDocument();
        Element root = frame.createElement("frame");
        frame.appendChild(root);
        root.setAttribute("captureMs", "0");
        root.setAttribute("encodeMs", "0");
        Element picture = frame.createElement("paint");
        picture.setTextContent(paint.delta(sample(frame), true));
        root.appendChild(picture);
        out.write('\n');
        out.write(xml(frame).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if (out.size() > 8 * 1024 * 1024) throw new IllegalArgumentException("图面过大");
    }

    private long clockIntervalNanos() {
        return Math.max(1L, (long)Math.ceil(1e9 / frequency));
    }

    private void setFrequency(String text) {
        double value;
        try { value = Double.parseDouble(text); }
        catch (NumberFormatException error) { value = Double.NaN; }
        // The host validates the requested rate before forwarding it.
        if (!Double.isFinite(value) || value <= 0)
            throw new SessionError("FREQUENCY_RANGE", "Expected a finite positive clock frequency");
        frequency = value;
        restartClockInterval();
    }

    private void restartClockInterval() {
        rateStart = System.nanoTime(); rateTicks = 0; actualFrequency = 0;
        nextTick = rateStart + clockIntervalNanos();
    }

    private void cancelFrameStep() {
        if (ticksLeft > 0) running = false;
        ticksLeft = 0;
        limitReached = false;
    }

    private void reset(Element init) {
        cancelFrameStep();
        // Detach invalidation listeners, including states currently offscreen.
        if (state == null) CircuitWorkbench.releaseState(project.getCircuitState());
        for (CircuitState root : roots.values()) CircuitWorkbench.releaseState(root);
        displays.reset();
        roots.clear();
        dirty.clear();
        state = new CircuitState(project, circuit);
        roots.put(circuit, state);
        primary.symbols = null;
        if (mirror != null) mirror.symbols = null;
        ticks = 0;
        // Restore only explicit root stimuli, before the first propagation.
        // Sending a sequence of pokes later can create spurious clock edges.
        if (init != null && init.hasAttribute("automatic")) {
            automatic = Boolean.parseBoolean(init.getAttribute("automatic"));
            restorePins(state, rootComponents, init);
        }
        state.getPropagator().propagate();
        // A handover of a storage-free root carries the elapsed tick count.
        // Without a clock there is no phase to replay (period one).
        if (init != null && init.hasAttribute("resumeTicks")) {
            int cycle = 1;
            for (Component c : rootComponents.values())
                if (c.getFactory() instanceof Clock)
                    cycle = commonPeriod(cycle, clockPeriod(c));
            ticks = Long.parseLong(init.getAttribute("resumeTicks"));
            if (ticks < 0) throw new IllegalArgumentException("无法恢复时钟");
            for (int i = 0; i < ticks % cycle; i++) {
                state.getPropagator().tick();
                state.getPropagator().propagate();
            }
        }
        held.clear(); pointers.clear(); failure = null; failureCode = null;
        roots.computeIfAbsent(view.root, this::createRoot);
        if (mirror != null) roots.computeIfAbsent(mirror.view.root, this::createRoot);
        if (traceView != null) roots.computeIfAbsent(traceView.root, this::createRoot);
        refreshActive();
        // Preserve the pending edge and count its entire interval.
        rateStart = running ? nextTick - clockIntervalNanos() : System.nanoTime();
        rateTicks = 0; actualFrequency = 0;
        if (peripheral != null) {
            peripheral.reset();
            capturePeripheral();
        }
    }

    private void restorePins(CircuitState root, Map<String, Component> components, Element owner) {
        NodeList pins = owner.getElementsByTagName("pin");
        for (int i = 0; i < pins.getLength(); i++) {
            Element item = (Element) pins.item(i);
            if (item.getParentNode() != owner) continue;
            drivePin(root, components.get(item.getAttribute("componentId")), item.getAttribute("bits"));
        }
    }

    private CircuitState createRoot(Circuit target) {
        return createRoot(target, null);
    }

    private CircuitState createRoot(Circuit target, Element restored) {
        CircuitState root = new CircuitState(project, target);
        try {
            if (restored != null && restored.getElementsByTagName("pin").getLength() != 0)
                restorePins(root, new CircuitSessionView(target, restored).components, restored);
            root.getPropagator().propagate();
            return root;
        } catch (RuntimeException | LinkageError error) {
            CircuitWorkbench.releaseState(root);
            throw error;
        }
    }

    private CircuitState shown(CircuitSessionView pane) {
        return pane.resolve(roots.get(pane.root));
    }

    private boolean oscillating() {
        for (CircuitState root : active) if (root.getPropagator().isOscillating()) return true;
        return false;
    }

    private void refreshActive() {
        // Two cameras can show the same root, even through distinct paths.
        active.clear();
        active.add(state);
        active.add(roots.get(view.root));
        if (mirror != null) active.add(roots.get(mirror.view.root));
        pending = false;
        for (CircuitState root : active) {
            boolean changed = dirty.contains(root) || StudioPropagation.pending(root);
            if (automatic && changed) {
                root.getPropagator().propagate();
                dirty.remove(root);
                changed = StudioPropagation.pending(root);
            }
            pending |= changed;
        }
        if (oscillating()) running = false;
        if (stable()) displays.capture(active);
    }

    private void navigate(Element request, boolean secondary) {
        Circuit target = request.hasAttribute("rootCircuit")
            ? file.getCircuit(request.getAttribute("rootCircuit")) : circuit;
        if (target == null) throw new SessionError("UNKNOWN_CIRCUIT", "Unknown circuit");
        CircuitState root = roots.get(target);
        boolean created = root == null;
        if (created) root = createRoot(target, request);
        try {
            if (secondary) mirror = new Camera(view.mirror(request, root));
            else {
                view.navigate(request, root, this::release);
                if (!Boolean.parseBoolean(request.getAttribute("keepTrace"))) {
                    trace.clear();
                    traceView = null;
                }
                memoryRequest = null;
            }
        } catch (RuntimeException | LinkageError error) {
            if (created) CircuitWorkbench.releaseState(root);
            throw error;
        }
        if (created) roots.put(target, root);
        // Swapping pane focus sends view and mirror separately, in either
        // order. The exact same instance in both slots is the intermediate
        // address. Keep both roots ticking until the other slot moves.
        if (mirror == null || mirror.view.root != view.root || !mirror.view.ids.equals(view.ids))
            refreshActive();
    }

    private void dropMirror() {
        mirror = null;
        refreshActive();
    }

    private boolean stable() {
        return !pending && failure == null && !oscillating();
    }

    private void capturePeripheral() {
        if (stable()) displays.capture(active);
        if (peripheral != null && stable() && peripheral.capture(state, ticks)) cancelFrameStep();
    }

    private void play() {
        cancelFrameStep();
        if (oscillating()) throw new SessionError("OSCILLATING", "Circuit is oscillating; reset or edit it first");
        automatic = true; settle();
        running = !oscillating();
        restartClockInterval();
    }

    private void setAutomatic(boolean value) {
        automatic = value;
        if (automatic) settle(); else running = false;
    }

    private void captureTrace(String cause) {
        // An independent root can be dormant behind a reader. Observing it
        // must neither tick it nor invent samples for someone else's clock.
        if (traceView != null && (active.contains(roots.get(traceView.root)) || cause.equals("reset")))
            trace.capture(shown(traceView), ticks, cause);
    }

    private void press(Component c, CircuitState local, Value value, String cause) {
        local.getInstanceState(c).setData(new InstanceDataSingleton(value));
        local.markComponentAsDirty(c);
        settle();
        captureTrace(cause);
    }

    private void release() {
        for (Map.Entry<Component, CircuitState> entry : held.entrySet())
            press(entry.getKey(), entry.getValue(), Value.FALSE, "button");
        held.clear();
        if (!pointers.isEmpty()) {
            CircuitState local = shown(view);
            for (MouseSource group : pointers) group.release(local);
            pointers.clear();
            settle();
            captureTrace("input");
        }
    }

    // A queued release from the previous view can carry the same component
    // id. Match the complete address before resolving the active device.
    private void mouse(Element request, CircuitState local) {
        NodeList path = request.getElementsByTagName("instance");
        if (!view.root.getName().equals(request.getAttribute("rootCircuit"))
                || path.getLength() != view.ids.size() || !file.contains(view.circuit))
            throw new SessionError("INPUT_NOT_OPERABLE", "Mouse target changed");
        for (int i = 0; i < path.getLength(); i++) {
            Element step = (Element) path.item(i);
            if (step.getParentNode() != request || !view.ids.get(i).equals(step.getAttribute("id")))
                throw new SessionError("INPUT_NOT_OPERABLE", "Mouse target changed");
        }
        if (!automatic || !stable())
            throw new SessionError("PERIPHERAL_NOT_READY", "No stable mouse target");
        Component anchor = view.components.get(request.getAttribute("componentId"));
        MouseSource group = MouseSource.drive(local, anchor, request);
        if (request.getAttribute("valid").equals("0") && request.getAttribute("buttons").equals("00000"))
            pointers.remove(group);
        else pointers.add(group);
        settle();
        captureTrace("input");
    }

    private void settle() {
        if (!automatic) {
            dirty.add(roots.get(view.root));
            pending = true;
            return;
        }
        pending = false;
        for (CircuitState root : active) {
            root.getPropagator().propagate();
            dirty.remove(root);
            pending |= StudioPropagation.pending(root);
        }
        if (oscillating()) running = false;
        capturePeripheral();
    }

    private void tick() {
        for (CircuitState root : active) root.getPropagator().tick();
        if (!automatic) dirty.addAll(active);
        ticks++; rateTicks++; settle();
        captureTrace("tick"); version++;
        if (ticksLeft > 0 && --ticksLeft == 0) {
            limitReached = true;
            running = false;
        }
    }

    private void drivePin(CircuitState local, Component c, String bits) {
        if (c == null || !(c.getFactory() instanceof Pin) || !Pin.FACTORY.isInputPin(Instance.getInstanceFor(c)))
            throw new SessionError("INPUT_NOT_OPERABLE", "Not an input pin");
        view.checkInput(c);
        BitWidth width = c.getAttributeSet().getValue(StdAttr.WIDTH);
        if (bits.length() != width.getWidth() || !bits.matches("[01x]+")) throw new SessionError("INPUT_FORMAT", "Input value out of range");
        Value[] values = new Value[bits.length()];
        for (int i = 0; i < values.length; i++) {
            char bit = bits.charAt(bits.length() - 1 - i);
            values[i] = bit == '0' ? Value.FALSE : bit == '1' ? Value.TRUE : Value.UNKNOWN;
        }
        Pin.FACTORY.setValue(local.getInstanceState(c), Value.create(values));
        local.markComponentAsDirty(c);
    }

    // Validate the entire assignment in the same session lock as a poke.
    // Never drive a displayed child instance or show an intermediate vector.
    private void inputVector(Element request, CircuitState local) {
        if (view.nested()) throw new SessionError("PARENT_INPUT", "Not the root instance");
        if (!view.root.getName().equals(request.getAttribute("circuit")))
            throw new SessionError("INPUT_NOT_OPERABLE", "The shown circuit changed");
        if (running || !automatic) throw new SessionError("INPUT_NOT_OPERABLE", "Pause the clock and enable propagation");
        Map<Component, Value> values = new LinkedHashMap<>();
        NodeList pins = request.getElementsByTagName("pin");
        for (int i = 0; i < pins.getLength(); ++i) {
            Element item = (Element) pins.item(i);
            Component pin = view.components.get(item.getAttribute("componentId"));
            if (pin == null || !(pin.getFactory() instanceof Pin) ||
                    !Pin.FACTORY.isInputPin(Instance.getInstanceFor(pin)))
                throw new SessionError("INPUT_NOT_OPERABLE", "Not an input pin");
            view.checkInput(pin);
            String bit = item.getAttribute("bits");
            if (pin.getAttributeSet().getValue(StdAttr.WIDTH).getWidth() != 1 ||
                    (!bit.equals("0") && !bit.equals("1")) || values.containsKey(pin))
                throw new SessionError("INPUT_FORMAT", "Expected one value per one-bit pin");
            values.put(pin, bit.equals("1") ? Value.TRUE : Value.FALSE);
        }
        for (Component part : view.components.values()) {
            if (part.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(part))
                    && !values.containsKey(part)) throw new SessionError("INPUT_FORMAT", "Missing input");
        }
        for (Map.Entry<Component, Value> entry : values.entrySet()) {
            Pin.FACTORY.setValue(local.getInstanceState(entry.getKey()), entry.getValue());
            local.markComponentAsDirty(entry.getKey());
        }
        settle();
    }

    private void command(Element request) {
        String op = request.getTagName();
        if (op.equals("mirror") || op.equals("mirror-stop")) {
            // The second pane never takes control of the clock or the shown
            // instance. In particular it must not release a button or clear a trace.
            if (op.equals("mirror")) navigate(request, true); else dropMirror();
            version++;
            return;
        }
        if (op.equals("view")) { navigate(request, false); version++; return; }
        Map<String, Component> components = view.components;
        CircuitState local = shown(view);
        if (op.equals("trace")) {
            String signals = request.getAttribute("signals");
            trace.configure(signals, components);
            traceView = signals.isEmpty() ? null : view.snapshot();
            captureTrace("start");
        } else if (op.equals("trace-stop")) trace.stop();
        else if (op.equals("reset")) { peripheralGeneration++; reset(null); trace.reset(); captureTrace("reset"); }
        else if (op.equals("tick")) {
            cancelFrameStep(); running = false; tick();
        } else if (op.equals("play")) play();
        else if (op.equals("pause")) running = false;
        // Toggles read this session's own state, so rapid requests cannot act on a stale frame.
        else if (op.equals("toggle-clock")) { if (running) running = false; else play(); }
        else if (op.equals("toggle-propagation")) setAutomatic(!automatic);
        else if (op.equals("configure")) {
            if (request.hasAttribute("frequency")) setFrequency(request.getAttribute("frequency"));
            if (request.hasAttribute("automatic")) setAutomatic(request.getAttribute("automatic").equals("true"));
        } else if (op.equals("step")) {
            running = false; automatic = false;
            pending = false;
            for (CircuitState root : active) {
                StudioPropagation.step(root);
                dirty.remove(root);
                pending |= StudioPropagation.pending(root);
            }
            capturePeripheral();
        } else if (op.equals("peripheral") || op.equals("drive") || op.equals("pin-pulse") || op.equals("next-frame")) {
            if (peripheralGeneration != Long.parseLong(request.getAttribute("generation")))
                throw new SessionError("PERIPHERAL_CHANGED", "Stale panel generation");
            if (op.equals("peripheral")) {
                Peripheral next = new Peripheral(request, rootComponents);
                cancelFrameStep();
                next.inherit(peripheral);
                peripheral = next;
                peripheralGeneration++;
                capturePeripheral();
            } else {
                if (peripheral == null || !automatic || !stable())
                    throw new SessionError("PERIPHERAL_NOT_READY", "No stable root state");
                if (op.equals("next-frame")) {
                    if (running || !peripheral.hasCommit())
                        throw new SessionError("PERIPHERAL_NOT_READY", "Select a commit word and pause first");
                    play();
                    if (running) ticksLeft = 1024;
                } else if (op.equals("pin-pulse")) {
                    peripheral.pulse(request.getAttribute("componentId"), state, () -> {
                        settle();
                        captureTrace("pulse");
                    });
                } else {
                    peripheral.drive(request, state);
                    settle();
                    captureTrace("input");
                }
            }
        } else if (op.equals("mouse")) {
            mouse(request, local);
        } else if (op.equals("inputs")) {
            inputVector(request, local);
        } else if (op.equals("poke")) {
            Component c = components.get(request.getAttribute("componentId"));
            if (c == null) throw new SessionError("INPUT_NOT_OPERABLE", "Unknown input");
            view.checkInput(c);
            InstancePoker poker;
            if (c.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(c))) poker = new Pin.PinPoker();
            else if (c.getFactory() instanceof Clock) poker = new Clock.ClockPoker();
            else throw new SessionError("INPUT_NOT_OPERABLE", "Only input pins and clocks can be poked");
            int x = Integer.parseInt(request.getAttribute("x")), y = Integer.parseInt(request.getAttribute("y"));
            if (!c.getBounds().expand(2).contains(x, y)) throw new SessionError("INPUT_OUTSIDE", "Click outside component");
            InstanceState instance = local.getInstanceState(c);
            // A plain AWT event source avoids the native GUI's subcircuit-clone dialog.
            java.awt.Canvas source = new java.awt.Canvas();
            MouseEvent press = new MouseEvent(source, MouseEvent.MOUSE_PRESSED, 0, 0, x, y, 1, false, MouseEvent.BUTTON1);
            MouseEvent release = new MouseEvent(source, MouseEvent.MOUSE_RELEASED, 0, 0, x, y, 1, false, MouseEvent.BUTTON1);
            poker.init(instance, press); poker.mousePressed(instance, press); poker.mouseReleased(instance, release);
            local.markComponentAsDirty(c); settle();
        } else if (op.equals("memory") || op.equals("memory-write")) {
            Component c = components.get(request.getAttribute("componentId"));
            if (c == null || !c.getFactory().getName().equals("RAM")) throw new SessionError("NOT_RAM", "Select RAM in this instance");
            // Validate the page here: the frame thread renders it later and must not fail on it.
            StudioMemory.page(c, local, request, request.getOwnerDocument());
            if (op.equals("memory-write")) { StudioMemory.write(c, local, request); settle(); }
            memoryRequest = request;
        } else if (op.equals("input") || op.equals("pulse") || op.equals("button")) {
            Component c = components.get(request.getAttribute("componentId"));
            // Releasing a button that is not held (another instance is shown, or a
            // reset already let go of it) has nothing to release.
            boolean release = op.equals("button") && !request.getAttribute("value").equals("1");
            if (release && (c == null || !held.containsKey(c))) { version++; return; }
            if (c == null) throw new SessionError("INPUT_NOT_OPERABLE", "Unknown input");
            if (op.equals("pulse") || op.equals("button")) {
                if (!c.getFactory().getName().equals("Button")) throw new SessionError("INPUT_NOT_OPERABLE", "Not a button");
                Value[] values = op.equals("pulse") ? new Value[] {Value.TRUE, Value.FALSE} : new Value[] {request.getAttribute("value").equals("1") ? Value.TRUE : Value.FALSE};
                for (Value v : values) press(c, local, v, op);
                if (values[values.length - 1] == Value.TRUE) held.put(c, local); else held.remove(c);
            } else {
                drivePin(local, c, request.getAttribute("bits"));
                settle();
            }
        } else if (!op.equals("sample")) throw new IllegalArgumentException("Unknown command");
        if (!running && ticksLeft > 0) cancelFrameStep();
        if (Arrays.asList("poke", "input", "inputs", "step", "memory-write").contains(op))
            captureTrace(op);
        if (view.root == circuit && !view.nested()
                && (op.equals("input") || op.equals("inputs") || op.equals("poke") || op.equals("reset") || op.equals("drive")))
            rootInputPending = true;
        version++;
    }

    private void metadata(Element root) {
        root.setAttribute("circuit", view.circuit.getName());
        root.setAttribute("commandSequence", String.valueOf(commandSequence));
        root.setAttribute("ticks", String.valueOf(ticks));
        root.setAttribute("running", String.valueOf(running));
        root.setAttribute("automatic", String.valueOf(automatic));
        root.setAttribute("pending", String.valueOf(pending));
        root.setAttribute("frequency", String.valueOf(frequency));
        root.setAttribute("actualFrequency", String.valueOf(running && ticksLeft == 0 ? actualFrequency : 0));
        root.setAttribute("oscillating", String.valueOf(oscillating()));
        if (failure != null) root.setAttribute("failure", failure);
        if (failureCode != null) root.setAttribute("failureCode", failureCode);
    }

    /** A value as the frames carry it: binary digits, most significant first; `-` without width. */
    private static String bits(Value value) {
        if (value == Value.TRUE) return "1";
        if (value == Value.FALSE) return "0";
        return value.getWidth() == 0 ? "-" : value.toDisplayString(2).replace(" ", "");
    }

    /** Each pane tracks its own instance, component values, and paint deltas.
     * Only the frame worker encodes paint, outside the circuit lock. */
    private final class Camera {
        final CircuitSessionView view;
        final CircuitPaint paint = new CircuitPaint();
        final Map<String, String> sent = new HashMap<>();
        final Map<String, String> sentMemory = new HashMap<>();
        long sentGeneration = -1;
        SymbolCache symbols;

        Camera(CircuitSessionView view) { this.view = view; }

        CircuitPaint.Recorded capture(Element root, CircuitState state) {
            Document result = root.getOwnerDocument();
            boolean full = view.generation != sentGeneration;
            if (full) { sentGeneration = view.generation; sent.clear(); sentMemory.clear(); symbols = null; }
            root.setAttribute("full", String.valueOf(full));
            if (view.root != circuit) root.setAttribute("rootCircuit", view.root.getName());
            for (String id : view.ids) {
                Element instance = result.createElement("instance");
                instance.setAttribute("id", id);
                root.appendChild(instance);
            }
            Map<String, Component> components = view.components;
            boolean settled = stable();
            StringBuilder ports = new StringBuilder();
            for (Map.Entry<String, Component> entry : components.entrySet()) {
                Component c = entry.getValue();
                String control = null, input = null;
                if (c.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(c))) {
                    control = view.nested() ? "parent-input" : "input";
                    input = bits(Pin.FACTORY.getValue(state.getInstanceState(c)));
                }
                if (c.getFactory().getName().equals("Button")) control = "pulse";
                if (c.getFactory() instanceof Clock) control = "clock";
                ports.setLength(0);
                for (int i = 0; i < c.getEnds().size(); i++) {
                    if (i > 0) ports.append('|');
                    ports.append(bits(state.getValue(c.getEnd(i).getLocation())));
                }
                String text = ports.toString(), key = control == null ? text : control + "\n" + input + "\n" + text;
                String display = settled ? displays.sample(state, c) : null;
                if (display != null) key += "\n" + display;
                // A whole program may have run between two pictures with
                // identical port values. Reuse the immutable image until a write.
                String vram = displays.vram(state, c);
                boolean changed = vram != null && !vram.equals(sentMemory.put(entry.getKey(), vram));
                if (key.equals(sent.put(entry.getKey(), key)) && !changed) continue;
                Element item = result.createElement("component");
                item.setAttribute("id", entry.getKey());
                if (control != null) item.setAttribute("control", control);
                if (input != null) item.setAttribute("input", input);
                if (display != null) item.setAttribute("display", display);
                if (vram != null) item.setAttribute("vram", vram);
                item.setTextContent(text);
                root.appendChild(item);
            }
            if (!automatic || pending || state.getPropagator().isOscillating()) {
                symbols = null;
                return CircuitPaint.record(view, state);
            }
            if (symbols == null) symbols = new SymbolCache();
            return CircuitPaint.record(view, state, symbols, sent);
        }

        void encode(Element root, CircuitPaint.Recorded recording) {
            Element picture = root.getOwnerDocument().createElement("paint");
            picture.setTextContent(paint.delta(recording, root.getAttribute("full").equals("true")));
            root.appendChild(picture);
        }
    }

    private CircuitPaint.Recorded sample(Document result) throws Exception {
        Element root = result.getDocumentElement();
        metadata(root);
        if (peripheral != null) {
            Element panel = peripheral.sample(result, this.state, ticks, stable(), peripheralGeneration);
            panel.setAttribute("limitReached", Boolean.toString(limitReached));
            root.appendChild(panel);
        } else root.setAttribute("peripheralGeneration", Long.toString(peripheralGeneration));
        CircuitState local = shown(view);
        CircuitPaint.Recorded recorded = primary.capture(root, local);
        if (memoryRequest != null) root.appendChild(StudioMemory.page(view.components.get(memoryRequest.getAttribute("componentId")), local, memoryRequest, result));
        if (traceView != null && (traceView.root != view.root || !traceView.ids.equals(view.ids)))
            root.setAttribute("traceHidden", "true");
        Element waveform = trace.element(result, root.getAttribute("full").equals("true"));
        if (waveform != null) root.appendChild(waveform);
        return recorded;
    }

    private static final ThreadLocal<Transformer> XML = ThreadLocal.withInitial(() -> {
        try {
            Transformer transformer = TransformerFactory.newInstance().newTransformer();
            transformer.setOutputProperty(OutputKeys.OMIT_XML_DECLARATION, "yes");
            return transformer;
        } catch (TransformerConfigurationException error) {
            throw new IllegalStateException(error);
        }
    });

    private static String xml(Document result) throws Exception {
        StringWriter xml = new StringWriter();
        XML.get().transform(new DOMSource(result), new StreamResult(xml));
        return xml.toString();
    }

    private static void print(PrintStream protocol, String line) {
        synchronized (protocol) { protocol.println(line); protocol.flush(); }
    }

    private static void send(Document result, PrintStream protocol) throws Exception {
        print(protocol, xml(result));
    }

    private void driveClock() throws InterruptedException {
        while (!running || !automatic) wait();
        long now = System.nanoTime();
        // A manual step has no pacing delay. Retain the normal bounded
        // batches so a pause, reset or another command can interrupt it.
        if (ticksLeft > 0) nextTick = now;
        long interval = ticksLeft > 0 ? 0 : clockIntervalNanos();
        // A pause or input should only have to wait for the current tick.
        boolean idle = version == rendered;
        // Keep individual, observable edges apart. For faster clocks retain
        // fractional phase, but never replay a queue of overdue batches.
        boolean single = interval >= 16_000_000L;
        if (!single && interval > 0 && now - nextTick > 32_000_000L)
            nextTick = now + interval - 16_000_000L;
        for (int count = 0; running && now >= nextTick && count < 32 && !commandWaiting; count++) {
            tick();
            nextTick = (single ? now : nextTick) + interval;
        }
        if (idle && version != rendered) notifyAll();
        if (interval > 0 && now >= nextTick) nextTick = now + interval;
        now = System.nanoTime();
        if (interval > 0 && rateTicks > 0 && now - rateStart >= 1_000_000_000L) {
            actualFrequency = rateTicks * 1e9 / (now - rateStart); rateTicks = 0; rateStart = now;
            // The last batch's execution time belongs to the completed window.
            nextTick = now + interval;
        }
        // A command can wake this wait to change frequency or stop the run.
        // Keep the previous minimum yield between catch-up batches.
        if (running) TimeUnit.NANOSECONDS.timedWait(this, Math.max(1_000_000L, nextTick - System.nanoTime()));
    }

    private void startWorkers(PrintStream protocol) {
        Thread clock = new Thread(() -> {
            while (true) {
                synchronized (this) {
                    try {
                        driveClock();
                    } catch (Throwable error) {
                        running = false; failure = error.toString(); failureCode = "CLOCK_FAILURE";
                        version++; notifyAll();
                    }
                }
            }
        }, "studio-clock");
        clock.setDaemon(true); clock.start();
        Thread frames = new Thread(() -> {
            long lastCommand = -1, nextAutomaticFrame = 0;
            try {
                DocumentBuilder builder = DocumentBuilderFactory.newInstance().newDocumentBuilder();
                while (true) {
                    Document result;
                    CircuitPaint.Recorded recorded, extra = null;
                    Camera second;
                    Element pane = null;
                    long started, captured;
                    synchronized (this) {
                        while (version == rendered) wait();
                        // Coalesce automatic ticks. Never make the next manual
                        // step, pause or view change wait for this deadline.
                        while (lastCommand == commandSequence && running && automatic) {
                            long remaining = nextAutomaticFrame - System.nanoTime();
                            if (remaining <= 0) break;
                            TimeUnit.NANOSECONDS.timedWait(this, remaining);
                        }
                        started = System.nanoTime();
                        result = builder.newDocument(); result.appendChild(result.createElement("frame"));
                        recorded = sample(result); rendered = version; lastCommand = commandSequence;
                        second = mirror;
                        if (second != null) {
                            try {
                                pane = result.createElement("mirror");
                                pane.setAttribute("circuit", second.view.circuit.getName());
                                extra = second.capture(pane, shown(second.view));
                            } catch (RuntimeException | LinkageError error) {
                                // A disappearing substate must not end the interactive run.
                                dropMirror();
                            }
                        }
                        captured = System.nanoTime();
                        if (rootInputPending) { rootInputPending = false; notifyAll(); }
                    }
                    // What changed, its JSON and the XML do not hold the live circuit lock.
                    primary.encode(result.getDocumentElement(), recorded);
                    if (extra != null) {
                        try {
                            second.encode(pane, extra);
                            result.getDocumentElement().appendChild(pane);
                        } catch (RuntimeException | LinkageError error) {
                            synchronized (this) { if (mirror == second) dropMirror(); }
                        }
                    }
                    String xml = xml(result), root = "<frame";
                    // Keep the original 16 MB protocol bound even on two large circuits.
                    // Leave room for timing attributes and the trailing newline.
                    if (pane != null && pane.getParentNode() != null && xml.length() > 5_000_000
                            && xml.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 15_999_800) {
                        result.getDocumentElement().removeChild(pane);
                        synchronized (this) { if (mirror == second) dropMirror(); }
                        xml = xml(result);
                    }
                    // The timing covers the serialization, so it joins the root tag afterwards.
                    print(protocol, root + " captureMs=\"" + (captured - started) / 1e6 + "\" encodeMs=\""
                        + (System.nanoTime() - captured) / 1e6 + "\"" + xml.substring(root.length()));
                    nextAutomaticFrame = System.nanoTime() + 16_000_000L;
                }
            } catch (Throwable error) {
                error.printStackTrace(System.err);
                try {
                    Document result = DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument();
                    result.appendChild(result.createElement("frame-error"));
                    synchronized (this) {
                        running = false; failure = error.toString(); failureCode = SessionError.code(error);
                        metadata(result.getDocumentElement());
                    }
                    send(result, protocol);
                } catch (Exception ignored) { }
            }
        }, "studio-frames");
        frames.setDaemon(true); frames.start();
    }

    /**
     * The check mode: one circuit snapshot per request, without a run of its own.
     *
     * The class that serves a live run also answers bounded vector and trace
     * checks, so one native entry point and one line protocol cover every
     * simulation. Each request loads its own copy of its document: trace program
     * stimuli mutate ROM contents, and no state may carry over to the next
     * check. The reply is {@code ok<TAB>base64(result)} or
     * {@code error<TAB>message}; a rejected circuit ends the process so nothing
     * is served after a native failure.
     */
    private static void verifyLoop(Path runtime, String runtimeSha, DocumentBuilder parser, PrintStream protocol) throws Exception {
        if (!digest(runtime).equals(runtimeSha)) {
            reply(protocol, "error", "运行时已改变");
            System.exit(2);
        }
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"), 1 << 16);
        String line;
        while ((line = in.readLine()) != null) {
            try {
                if (line.length() > 200_000_000) throw new IllegalArgumentException("请求过长");
                int tab = line.indexOf('\t');
                if (tab < 0) throw new IllegalArgumentException("校验请求缺少电路文本");
                Element request = parser.parse(new ByteArrayInputStream(Base64.getDecoder().decode(line.substring(0, tab)))).getDocumentElement();
                byte[] text = Base64.getDecoder().decode(line.substring(tab + 1));
                reply(protocol, "ok", verify(request, text, runtimeSha, parser));
            } catch (Throwable error) {
                error.printStackTrace(System.err);
                String message = error.getMessage() == null ? error.toString() : error.getMessage();
                reply(protocol, "error", message);
                System.exit(2);
            }
        }
        System.exit(0);
    }

    /** Checks one document: the request names its file and directory, the text is its bytes. */
    private static byte[] verify(Element request, byte[] text, String runtimeSha, DocumentBuilder parser) throws Exception {
        Element operation = null;
        for (Node child = request.getFirstChild(); child != null; child = child.getNextSibling())
            if (child instanceof Element) { operation = (Element) child; break; }
        if (operation == null || !(operation.getTagName().equals("simulate") || operation.getTagName().equals("trace")))
            throw new IllegalArgumentException("校验只接受 simulate 或 trace");
        List<String> loaderMessages = new ArrayList<>();
        LogisimFile file = NativeCircuitLoader.openChecked(text, request.getAttribute("name"),
            directory(request), loaderMessages);
        for (String message : loaderMessages) System.err.println("loader: " + message);
        Document result = parser.newDocument();
        Element root = result.createElement("result");
        root.setAttribute("runtimeJarSha256", runtimeSha);
        root.setAttribute("runtimeVersion", String.valueOf(com.cburch.logisim.Main.VERSION));
        result.appendChild(root);
        if (operation.getTagName().equals("simulate")) CircuitWorkbench.simulate(file, operation, result);
        else CircuitWorkbench.trace(file, operation, result);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        TransformerFactory.newInstance().newTransformer().transform(new DOMSource(result), new StreamResult(bytes));
        return bytes.toByteArray();
    }

    /** The folder relative libraries resolve in; none for a document without a file. */
    private static File directory(Element request) {
        String directory = request.getAttribute("directory");
        return directory.isEmpty() ? null : new File(directory);
    }

    private static void reply(PrintStream protocol, String status, String message) {
        reply(protocol, status, message.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private static void reply(PrintStream protocol, String status, byte[] payload) {
        synchronized (protocol) {
            protocol.println(status + "\t" + Base64.getEncoder().encodeToString(payload));
            protocol.flush();
        }
    }

    static String digest(Path path) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(path)) {
            byte[] block = new byte[65536];
            for (int n; (n = in.read(block)) >= 0;) digest.update(block, 0, n);
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    private static Thread prepareGraphics(DocumentBuilder parser, byte[] text) {
        // The first frame's fonts, text and XML writing load beside the project.
        Document warm = parser.newDocument();
        warm.appendChild(warm.createElement("warm"));
        Thread warmUp = new Thread(() -> {
            try {
                CircuitPaint.warmUp(text);
                xml(warm);
            } catch (Throwable ignored) {
                // Only time is lost.
            }
        }, "warm-up");
        warmUp.setDaemon(true);
        warmUp.start();
        return warmUp;
    }

    public static void main(String[] args) throws Exception {
        System.setProperty("java.awt.headless", "true");
        // The host reads UTF-8 whatever the platform's encoding (labels, messages).
        PrintStream protocol = new PrintStream(new BufferedOutputStream(new FileOutputStream(FileDescriptor.out), 1 << 16), false, "UTF-8");
        System.setOut(System.err);
        DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
        f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        f.setFeature("http://xml.org/sax/features/external-general-entities", false);
        DocumentBuilder parser = f.newDocumentBuilder();
        // --verify {runtime} {runtime digest} circuit checks, a document per line
        // (no arguments)                      a live run: the first line is the document
        if (args.length == 3 && args[0].equals("--verify")) {
            verifyLoop(Paths.get(args[1]).toAbsolutePath().normalize(), args[2], parser, protocol);
            return;
        }
        // The menu or an edit can start an empty process. No file,
        // library path or input is available until the real start.
        boolean preparing = args.length == 1 && args[0].equals("--prepare");
        Thread graphics = null;
        if (preparing) {
            graphics = prepareGraphics(parser, new byte[0]);
            // Acknowledge the protocol before loading built-in tools.
            // The host can queue a fast click while those classes load.
            protocol.print("prepared\n");
            protocol.flush();
            try {
                new NativeCircuitLoader.CheckedLoader(null);
            } catch (RuntimeException | LinkageError ignored) {
                // The ordinary load below reports any actual loader error.
            }
        }
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"), 1 << 16);
        List<String> loaderMessages = new ArrayList<>();
        CircuitSession session;
        String resumeClock;
        try {
            // base64(init) TAB base64(document text); init names the file, its directory and the run.
            String first = in.readLine();
            if (first == null) { System.exit(0); return; }
            int tab = first.indexOf('\t');
            if (tab < 0) throw new IllegalArgumentException("运行请求缺少电路文本");
            Element init = parser.parse(new ByteArrayInputStream(Base64.getDecoder().decode(first.substring(0, tab)))).getDocumentElement();
            resumeClock = init.getAttribute("resumeClock");
            byte[] text = Base64.getDecoder().decode(first.substring(tab + 1));
            first = null;
            if (graphics == null) graphics = prepareGraphics(parser, text);
            session = new CircuitSession(NativeCircuitLoader.openChecked(text, init.getAttribute("name"),
                directory(init), loaderMessages), init);
        } catch (Throwable error) {
            // The host learns why the run could not start instead of only seeing the exit.
            error.printStackTrace(System.err);
            for (String message : loaderMessages) System.err.println("loader: " + message);
            Document result = parser.newDocument();
            Element failure = result.createElement("start-error"); result.appendChild(failure);
            failure.setAttribute("error", error.toString());
            String code = SessionError.code(error);
            if (code != null) failure.setAttribute("code", code);
            if (error.getMessage() != null) failure.setAttribute("message", error.getMessage());
            send(result, protocol);
            System.exit(1);
            return;
        }
        for (String message : loaderMessages) System.err.println("loader: " + message);
        // Project loading can overlap font initialization. The first real
        // label measurement must not race it: the same one-character label
        // can otherwise move by a unit between independent loads.
        graphics.join();
        // A trace or poke crossing from the live Rust run must see the
        // last settled phase before the first native tick. No clock debt
        // accrues while loading this private copy of the document.
        boolean defer = resumeClock.equals("command");
        if (defer || resumeClock.equals("play")) session.play();
        if (!defer) session.startWorkers(protocol);
        String line;
        while ((line = in.readLine()) != null) {
            Document result = parser.newDocument();
            Element ack = result.createElement("ack"); result.appendChild(ack);
            try {
                Element request = parser.parse(new ByteArrayInputStream(line.getBytes("UTF-8"))).getDocumentElement();
                // One ack per line, in the order the lines came: the host pairs them by order.
                session.commandWaiting = true;
                synchronized (session) {
                    session.commandWaiting = false;
                    // Reserve the view's sequence only after the old root has
                    // been captured. The frame thread sends in order, so the
                    // view need not wait for encoding or the socket write.
                    if (request.getTagName().equals("view"))
                        while (session.rootInputPending) session.wait();
                    session.commandSequence++;
                    session.command(request);
                    session.notifyAll();
                    session.metadata(ack);
                }
            } catch (Throwable error) {
                error.printStackTrace(System.err);
                ack.setAttribute("error", error.toString());
                String code = SessionError.code(error);
                if (code != null) ack.setAttribute("code", code);
                if (error.getMessage() != null) ack.setAttribute("message", error.getMessage());
            }
            send(result, protocol);
            if (defer) {
                defer = false;
                session.startWorkers(protocol);
            }
        }
        System.exit(0);
    }
}
