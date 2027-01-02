# Wait for a transfer and check what was stored

[中文](zh/events.md)

Run the [handshake example](examples/handshake.py). Python sends A, A, B to a circuit built from a register and an AND gate. The receiver stalls for two rising edges, then accepts three bytes.

```sh
vibelogisim run --example handshake
```

```text
T5  A
T7  A
T9  B
```

The data lines stay the same between the two A transfers. Count the handshakes and check the register after each edge. The sender runs only in Python. It adds no dependency to the circuit.

Use `simulate()` on a project, draft or [desktop snapshot](desktop.md) for these independent runs. To inspect storage directly, [read RAM](#check-ram-by-instance-and-address) or [check when a panel refreshes](peripherals.md#check-when-a-panel-refreshes).

## Stop at the next transfer

Use `vibelogisim guide --json` to find `handshake.py`. Copy it next to your own script and run your script with Python. Include the input pins in `observe` so the callback can read them.

```python
from handshake import receiver, sender
from vibelogisim import Project

def received(e):
    return e.accepted("clk", "Valid", "Ready")

with Project.new() as project, project.edit() as draft:
    c = draft.main
    receiver(c)
    probes = {pin.label: pin for pin in c.find("Pin")}
    probes["clk"] = c.one("Clock").out
    with c.simulate(observe=probes) as s:
        s.respond(sender(b"AAB"), drives=("Valid", "Data"))
        trace = []
        s.watch(trace.append)
        s.set(Reset=1, Ready=0)
        s.set(Reset=0)
        s.tick(4)
        s.set(Ready=1)
        hit = s.next_event(limit=20, received=received)
        word = hit.before.read("Data")
        assert hit.after.ticks == 5
        assert hit.after.read("Last") == word == ord("A")
```

`accepted` requires a rising edge on the one-bit clock and a definite 1 on every qualifier immediately before that edge. Unknown bits never count as 1. Here, `Data` before the edge should equal `Last` after it.

| Wait for | Call |
| --- | --- |
| Ready high, including right now | `s.until("Ready", 1, limit=20)` |
| A change in the observed bits | `s.until_change("Data", limit=20)` |
| The next falling clock edge | `s.next_edge("clk", edge="falling", limit=20)` |
| The next accepted transfer | `s.next_event(limit=20, received=received)` |

`next_event` starts with the next action. Supply several named conditions to stop on the first matching action. `hit.matches` lists all conditions met on that action. Use `e.rising("clk")`, `e.falling("clk")` and ordinary Python expressions to define your own conditions.

`watch` calls each observer after every completed action from registration until the run ends. Observers share the same event. You can read the stop repeatedly. The next wait continues after it. The example stores events in `trace`, or you can filter them in a callback with `if received(e)`.

By default, each action advances all built-in clocks by one tick. With watchers or responders, waits and `tick(n)` process every tick, which can slow down long runs. A match on the last allowed action counts. `WaitTimeout` leaves the run at the last completed action with any outstanding requests or replies intact.

### Drive an external clock

In a circuit where `clk` is a driven and observed input initially low, supply the actions yourself. Reuse the same iterator so the second wait resumes where the first stopped.

```python
plan = iter([{"clk": 1}, {"clk": 0}, {"clk": 1}])
first = s.next_event(steps=plan, limit=3, rise=lambda e: e.rising("clk"))
second = s.next_event(steps=plan, limit=2, rise=lambda e: e.rising("clk"))
```

Each dictionary writes one simultaneous batch without advancing time. Use `None` for a built-in tick. `limit` counts these actions. If another action is needed after the iterator ends, the SDK raises `NO_STIMULUS`. Waiting alone never toggles an external clock pin.

## Let Python answer a request

Suppose a circuit keeps Req high until it sees Ack. In its open simulation `s`, observe `Reset`, `clk`, `Req` and `Ack`. Bind `Ack` and `Data` as circuit inputs, with at least 6 bits for `Data` to hold 42. Register the following function to answer on rising edges.

```python
def memory(e):
    if e.restarted or e.after.read("Reset"):
        return {"Ack": 0}
    if not e.rising("clk"):
        return {}
    if e.before.read("Req") and not e.before.read("Ack"):
        return {"Ack": 1, "Data": 42}
    return {"Ack": 0}

s.respond(memory, drives=("Ack", "Data"))
```

Registration reserves the inputs without driving them. You can start by asserting reset. Every `set`, tick and `reset()` then calls the function once. Return `{}` to hold the current values. Competing writes or writes outside the reserved inputs raise `DRIVE_CONFLICT`.

### Choose the reading for each decision

| Field | When it is available |
| --- | --- |
| `e.before` | The stable sample just before the action |
| `e.after` | Once the action has propagated, before replies |
| `e.settled` | After replies propagate together in one batch. Responders see `None` here |
| `e.inputs` | The initiating `set` batch, or `None` for a tick or restart |

Responders compare `before` with `after`. Watchers and stop conditions can also compare `after` with `settled`. A signal can rise and fall during one action. For a rising edge caused by the action, `accepted` checks qualifiers in `before`. For a reply-driven rising edge, it uses `after`. A restart never counts as an edge.

Check the receiving device separately. Simultaneous clock and data changes, derived clocks and brief pulses during propagation can make the stored value impossible to infer from adjacent stable samples alone.

All responders see the same event. Keep their private state independent. Their replies propagate once without another round of callbacks. Callbacks cannot advance or close this run. If a responder or its write fails, the original exception propagates and subsequent reads or advances raise `RESPONSE_FAILED`. Restart with a fresh simulation and fresh models.

## Use another circuit as the responder

For a synchronous memory with an external clock and asynchronous reset, open a second simulation called `ram`. Keep it open throughout the test. Replace the previous registration with `s.respond(connect(ram), drives=("Ack", "Data"))` after defining this function.

```python
def connect(ram):
    def answer(e):
        if e.restarted:
            ram.reset()
        request = e.before if e.rising("clk") else e.after
        reply = ram.set(clk=e.after.read("clk"), Reset=e.after.read("Reset"),
                        Req=request.read("Req"), Addr=request.read("Addr"))
        return {"Ack": reply.read("Ack"), "Data": reply.read("Data")}
    return answer
```

Observe `Addr` as well as the earlier request signals. The memory sees the pre-edge Req and Addr on a rising edge and receives updates between edges, including asynchronous reset. The two circuits must settle after one exchange. Put tightly coupled feedback in a single circuit.

- `s.set(Reset=1)` follows the wiring and model. If a device has dequeued a reply, check whether clearing the CPU's wait flag also clears the device's reply-valid flag.
- `s.reset()` restarts the whole run. Use `e.restarted` to reset each participant's private state.
- A [failure record](evidence.md) replays actual input batches, including replies. To test new memory or latency, rerun with the same external stimuli and assertions, letting the participants generate requests and replies again.

## Set inputs at power-on

`circuit.simulate(initial={"Clock": 1, "D": 6})` sets root input pins together before the first propagation. Clock starts high, so there is no rising edge. Calling `sim.set(Clock=1)` after a settled low creates one. With `drives`, use the bound aliases in `initial`.

`sim.reset()` restores startup values. `sim.reset(initial={"D": 9})` replaces them for this restart only and defaults the other pins. `sim.reset(initial={})` defaults all pins. `sim.clocked` reports whether there is a built-in clock to advance. You can also run an [external input sequence](sequence.md).

## Check RAM by instance and address

Run the [RAM example](examples/ram.py) in a fresh directory. It saves the wiring, reopens the file and tests the two instances. Omit the filename for a temporary file. Memory writes last only for that simulation.

```sh
vibelogisim run --example ram ram.circ
```

Both instances of `Cell` share a clock and receive `0xA5` at address 3. Each has its own write button. Reading the data inputs cannot show which RAM accepted the write. Use `sim.memory` to check addresses 2, 3 and 4.

```python
from vibelogisim import Project

with Project.open("ram.circ") as project:
    a = project.main.one("Cell", label="A").inside
    b = project.main.one("Cell", label="B").inside
    drives = {"A": a.one("Button"), "B": b.one("Button")}
    with project.simulate(drives=drives) as sim:
        sim.set(A=1, B=0)
        sim.tick()
        assert sim.memory(a.one("RAM"), offset=2, count=3) == (0, 165, 0)
        assert sim.memory(b.one("RAM"), offset=2, count=3) == (0, 0, 0)
```

Follow each placement from `project.main` through `.inside`. `project.circuit("Cell")` selects the shared definition and cannot distinguish A from B in this run.

| Tick | Action | A at addresses 2–4 | B at addresses 2–4 |
| --- | --- | --- | --- |
| T0 | Press A before the first rising edge | `(0, 0, 0)` | `(0, 0, 0)` |
| T1 | First rising edge | `(0, 165, 0)` | `(0, 0, 0)` |
| T3 | Release A, press B and reach the next rising edge | `(0, 165, 0)` | `(0, 165, 0)` |

## Read device state before the next action

`sim.received` and `sim.memory` are SDK methods. The earlier `received(e)` and `memory(e)` are user-defined callbacks.

Open the same `ram.circ` in a draft and add a live panel to the shared `Cell` definition. Press only A. Its panel should receive 1 while B's panel receives 0. Closing the draft leaves the file unchanged.

```python
from vibelogisim import Project

with Project.open("ram.circ") as project, project.edit() as draft:
    cell = draft.circuit("Cell")
    panel = cell.peripherals.display(
        (600, 200), inputs={"Mark": 1}, update="live",
        layers=[dict(id="text", kind="text", x=12, y=20, anchor="left",
                     content="{Mark}", size=16, color="#253340")],
    )
    cell.connect(cell.one("Button").out, panel.signals["Mark"])

    left, right = [draft.main.one("Cell", label=n).inside for n in ("A", "B")]
    buttons = {"L": left.one("Button"), "R": right.one("Button")}
    with draft.simulate(drives=buttons) as sim:
        sim.set(L=1, R=0)
        sim.tick()
        assert sim.memory(left.one("RAM"), offset=3, count=2) == (165, 0)
        screen = left.peripherals.displays.one()
        assert sim.received(screen) == {"Mark": "1"}
        assert sim.received(right.peripherals.displays.one()) == {"Mark": "0"}
```

Buttons and root pins can share a `set` batch. Parent circuits still drive nested pins. Buttons cannot be set in `initial`.

| Query | Result |
| --- | --- |
| `sim.memory(component, offset=0, count=1)` | Tuple of 1–128 unsigned RAM or ROM words. An out-of-range span fails as a whole |
| `sim.received(screen)` | Last accepted panel input bits by name. `None` means no frame, a `None` entry means an unconnected input, and a string of zeros is a received value |
| `sim.vram(screen)` | Stored pixel or character words, starting at the top left |
| `sim.matrix(component)` | Nonpersistent column-input LED matrix as rows, top to bottom, leftmost bit first |
| `sim.registers(component)` | Bit strings by register index for a bank recognized by the Rust engine, retaining `x` and `e` |

A panel with a refresh trigger can hold the previous frame while the wires change. With `observe=screen.signals`, compare `sim.read("Mark")` on the wire with `sim.received(screen)` for the [last accepted value](peripherals.md#check-when-a-panel-refreshes).

These queries read the current stable state without advancing time or changing the project. Read device values before the next action. Samples keep only the observed ports. Unsupported devices or layouts raise `UNSUPPORTED_DEVICE`.
