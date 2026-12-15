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
    private Peripheral peripheral;
    private long peripheralGeneration;
    // Explicit frame stepping uses the same clock thread, lock and trace.
    private int ticksLeft;
    private boolean limitReached;
    private int ticks;
    private Element memoryRequest;
    private final CircuitTrace trace = new CircuitTrace();
    private boolean running, automatic = true, pending;
    private double frequency = 2, actualFrequency;
    private long version, commandSequence, nextTick, rateStart = System.nanoTime();
    // Compared with version under the session lock. Only the first tick
    // since a sample needs to wake the frame thread.
    private long rendered = -1;
    // The command thread sets this before it acquires the circuit lock.
    private volatile boolean commandWaiting;
    private int rateTicks;
    private String failure, failureCode;
    // Buttons pressed through this session, in the state that holds them. They are
    // released before the view changes, while their component IDs still resolve.
    private final Map<Component, CircuitState> held = new LinkedHashMap<>();
    private final Camera primary;
    private Camera mirror;

    private CircuitSession(LogisimFile file, Element init) {
        this.file = file;
        circuit = file.getCircuit(init.getAttribute("circuit"));
        if (circuit == null) throw new SessionError("UNKNOWN_CIRCUIT", "Unknown circuit");
        project = new Project(file);
        view = new CircuitSessionView(circuit, init);
        primary = new Camera(view);
        rootComponents = view.components;
        reset(init);
        // The clock the run starts with, so no command has to set it before the first frame.
        if (init.hasAttribute("frequency")) setFrequency(init.getAttribute("frequency"));
    }

    private void setFrequency(String text) {
        double value;
        try { value = Double.parseDouble(text); }
        catch (NumberFormatException error) { value = Double.NaN; }
        if (!Double.isFinite(value) || value < .25 || value > 4096) throw new SessionError("FREQUENCY_RANGE", "Frequency must be 0.25–4096 ticks/s");
        frequency = value; nextTick = System.nanoTime() + (long)(1e9 / frequency);
        rateStart = System.nanoTime(); rateTicks = 0; actualFrequency = 0;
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
            NodeList pins = init.getElementsByTagName("pin");
            for (int i = 0; i < pins.getLength(); i++) {
                Element item = (Element) pins.item(i);
                drivePin(state, view.components.get(item.getAttribute("componentId")), item.getAttribute("bits"));
            }
        }
        state.getPropagator().propagate();
        held.clear(); failure = null; failureCode = null;
        roots.computeIfAbsent(view.root, this::createRoot);
        if (mirror != null) roots.computeIfAbsent(mirror.view.root, this::createRoot);
        refreshActive();
        rateStart = System.nanoTime(); rateTicks = 0; actualFrequency = 0;
        if (peripheral != null) {
            peripheral.reset();
            capturePeripheral();
        }
    }

    private CircuitState createRoot(Circuit target) {
        CircuitState root = new CircuitState(project, target);
        try {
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
    }

    private void navigate(Element request, boolean secondary) {
        Circuit target = request.hasAttribute("rootCircuit")
            ? file.getCircuit(request.getAttribute("rootCircuit")) : circuit;
        if (target == null) throw new SessionError("UNKNOWN_CIRCUIT", "Unknown circuit");
        CircuitState root = roots.get(target);
        boolean created = root == null;
        if (created) root = createRoot(target);
        try {
            if (secondary) mirror = new Camera(view.mirror(request, root));
            else {
                view.navigate(request, root, this::release);
                trace.clear();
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
        if (peripheral != null && stable() && peripheral.capture(state, ticks)) cancelFrameStep();
    }

    private void play() {
        cancelFrameStep();
        if (oscillating()) throw new SessionError("OSCILLATING", "Circuit is oscillating; reset or edit it first");
        automatic = true; settle();
        running = !oscillating();
        nextTick = System.nanoTime() + (long)(1e9 / frequency);
        rateStart = System.nanoTime(); rateTicks = 0; actualFrequency = 0;
    }

    private void setAutomatic(boolean value) {
        automatic = value;
        if (automatic) settle(); else running = false;
    }

    private void press(Component c, CircuitState local, Value value, String cause) {
        local.getInstanceState(c).setData(new InstanceDataSingleton(value));
        local.markComponentAsDirty(c);
        settle();
        trace.capture(local, ticks, cause);
    }

    private void release() {
        for (Map.Entry<Component, CircuitState> entry : held.entrySet())
            press(entry.getKey(), entry.getValue(), Value.FALSE, "button");
        held.clear();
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
        trace.capture(shown(view), ticks, "tick"); version++;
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
            trace.configure(request.getAttribute("signals"), components);
            trace.capture(local, ticks, "start");
        } else if (op.equals("trace-stop")) trace.stop();
        else if (op.equals("reset")) { peripheralGeneration++; reset(null); trace.reset(); trace.capture(shown(view), ticks, "reset"); }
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
                        trace.capture(local, ticks, "pulse");
                    });
                } else {
                    peripheral.drive(request, state);
                    settle();
                    trace.capture(local, ticks, "input");
                }
            }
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
            trace.capture(shown(view), ticks, op);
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
        root.setAttribute("actualFrequency", String.valueOf(actualFrequency));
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
        long sentGeneration = -1;
        SymbolCache symbols;

        Camera(CircuitSessionView view) { this.view = view; }

        CircuitPaint.Recorded capture(Element root, CircuitState state) {
            Document result = root.getOwnerDocument();
            boolean full = view.generation != sentGeneration;
            if (full) { sentGeneration = view.generation; sent.clear(); symbols = null; }
            root.setAttribute("full", String.valueOf(full));
            if (view.root != circuit) root.setAttribute("rootCircuit", view.root.getName());
            for (String id : view.ids) {
                Element instance = result.createElement("instance");
                instance.setAttribute("id", id);
                root.appendChild(instance);
            }
            Map<String, Component> components = view.components;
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
                if (key.equals(sent.put(entry.getKey(), key))) continue;
                Element item = result.createElement("component");
                item.setAttribute("id", entry.getKey());
                if (control != null) item.setAttribute("control", control);
                if (input != null) item.setAttribute("input", input);
                Peripheral.coordinates(item, c, state);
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
        long interval = ticksLeft > 0 ? 0 : (long)(1e9 / frequency);
        // A pause or input should only have to wait for the current tick.
        boolean idle = version == rendered;
        for (int count = 0; running && now >= nextTick && count < 32 && !commandWaiting; count++) {
            tick();
            nextTick += interval;
        }
        if (idle && version != rendered) notifyAll();
        if (now - nextTick > 100_000_000L) nextTick = now + interval;
        if (now - rateStart >= 1_000_000_000L) {
            actualFrequency = rateTicks * 1e9 / (now - rateStart); rateTicks = 0; rateStart = now;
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
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"), 1 << 16);
        List<String> loaderMessages = new ArrayList<>();
        CircuitSession session;
        try {
            // base64(init) TAB base64(document text); init names the file, its directory and the run.
            String first = in.readLine();
            if (first == null) { System.exit(0); return; }
            int tab = first.indexOf('\t');
            if (tab < 0) throw new IllegalArgumentException("运行请求缺少电路文本");
            Element init = parser.parse(new ByteArrayInputStream(Base64.getDecoder().decode(first.substring(0, tab)))).getDocumentElement();
            byte[] text = Base64.getDecoder().decode(first.substring(tab + 1));
            first = null;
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
        session.startWorkers(protocol);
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
        }
        System.exit(0);
    }
}
