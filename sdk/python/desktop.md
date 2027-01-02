# Work with an open circuit

[中文](zh/desktop.md)

To inspect or edit unsaved work, open the circuit in the Vibe Logisim desktop app on the same computer. Use Python 3.10 or later. The installed `vibelogisim` command can connect to a running workbench. Menu names below are English translations of the Chinese labels.

| What you need | Where to start |
| --- | --- |
| Let a local script apply undoable edits directly | [Connect a script](#connect-a-script) with `Project.attach()` |
| Follow a location copied from the canvas | [Inspect a copied selection](#inspect-a-copied-selection) |
| Read one file and let the desktop user review each proposed edit | [Use a one-time connection](#use-a-one-time-connection) with `Desktop` |
| Work independently on a file on disk | [Open a file](projects.md) with `Project.open(path)` |

## Connect a script

1. Copy the [inverter example](examples/inverter.circ) to `example.circ` in your working directory and open the copy in the workbench. To locate it in an installed wheel, run `vibelogisim guide --json`. Look next to the script at `examples.inverter.path`.
2. Under **File → External Connections**, allow local scripts to access and edit open circuits. This setting persists. Programs running under your OS account can discover the current document, read unsaved work and apply edits. Clear the checkbox to disconnect them.
3. Run these commands from the directory containing your copy. Use a fresh filename for each image.

```sh
vibelogisim live list --json
vibelogisim live inspect --file example.circ --json
vibelogisim live render diagram.png --file example.circ --circuit main
```

In the portable desktop bundle, use `./vibelogisim` or `.\vibelogisim.cmd` on Windows from the extracted folder. Pass the path to the open file.

For an existing Codex conversation, go to **Assistant → Assistant Settings → Codex** and allow access to open circuits. In the conversation, type `@` and choose Vibe Logisim. Turn off that setting to revoke access. Click the title at the top of the Assistant pane to find project conversations, or choose **Open Conversation from Codex** to find others. Switching conversations leaves permissions unchanged.

### If the window is missing

- An empty list `[]` means the query succeeded. Check that the right document is active and the relevant access setting is on.
- `ACCESS_DENIED` means this process cannot connect. The error reveals nothing about the setting. In Codex, request permission for just the failed read-only query through the client. If approved, retry that query only. Stop if permission is unavailable, denied or ineffective. Never substitute a disk copy or rerun a script containing `apply` or `replace`.
- With several windows, call `Project.windows()` and select one with `Project.attach(window=...)`. This also works for untitled documents. A path must match an active, accessible document. A missing match raises an error.

## Add an output without disturbing existing wiring

Save this as `edit.py` and run `vibelogisim run edit.py` on the open inverter copy. The new output `Copy` follows `A`, while `Y` stays inverted. For a preview only, omit the line containing `doc.apply()`. Leaving the edit block discards an unapplied draft.

```python
from vibelogisim import Project

with Project.attach("example.circ") as doc:
    print(doc.view, doc.signals())
    with doc.edit() as draft:
        c = draft.main
        before = c.snapshot()
        copy = c.output("Copy", (280, 180))
        c.connect(c.signal("A"), copy)
        before.assert_preserved(c)
        draft.picture("preview.png")
        print(doc.apply(draft, title="Add a non-inverting output"))
```

The script checks that the original connections survived. See [Branch from an existing signal](construction.md) to select individual bits, choose a branch row or column, or route several wires together with `c.route()`.

A draft picture defaults to the main circuit. Pass `circuit` for another definition or `row` for a measurement from the same draft revision.

| To do this | Use |
| --- | --- |
| Read the captured view and selection | `doc.view` |
| Read a page of live signals without advancing the clock | `doc.signals()` |
| Read up to 2,048 components from one live frame | `doc.sample()` |
| Start a separate experiment from power-on | `doc.simulate()` |
| Save a static diagram without advancing the clock | `doc.picture("static.png")` |
| Read the UTF-8 source and submit a whole-file edit | `doc.source()` and `doc.replace(xml)` |

The workbench keeps its undo history, simulation update rules and save policy. Save individual files in the window. For a file in an open project folder, autosave can write earlier unsaved changes too. Check the receipt before continuing.

- `state` is `applied` or `unchanged`. `dirty` reports remaining unsaved work. `saved` tells you whether this operation saved automatically.
- If `detached` is true, reconnect to see the current document. **Never repeat an applied edit**, even if the receipt lacks a change reference.
- Selecting another part or switching subcircuits in the same document leaves the draft aimed at its original circuit. The workbench waits up to 10 seconds for a drag, wire or property edit to finish. If the action is still in progress or the document has changed, a rejected commit returns `STALE_WORKSPACE`. Nothing was written or queued. Reconnect and inspect the new wiring before editing.

Attached edits preserve external library declarations. Use a file project to import libraries or new images. Only file projects expose `save`, `export`, `undo` and `redo` to Python.

For repeated queries, use a `Client` as in the next example. The first `windows()`, `reference()` or `change()` opens a query connection. Each call fetches fresh data. Make calls on one client sequentially. Each `client.attach(...)` has a separate connection. Leaving the client block or calling `client.close()` closes the remaining connections while keeping the desktop settings.

## Review a previous edit

If `doc.apply()` or `doc.replace()` returned a `change` reference, pass it to `client.change(receipt["change"])`. To pick up an edit in another conversation, open **Changes** in the connected window and copy the record with the button beside it or Ctrl+C (⌘C on macOS).

Paste text containing one `VL#` reference. The summary lists the circuits changed by that edit and those changed since.

```python
from vibelogisim import Client

with Client() as client:
    text = input("Paste one change reference > ")
    edit = client.change(text)
    print(edit["label"], edit["changedCircuits"])
    print("Circuits changed since that edit", edit["currentChangedCircuits"])
    if edit["changedCircuits"]:
        name = edit["changedCircuits"][0]
        detail = client.change(text, circuit=name)
        for key in ("before", "after", "current"):
            version = detail[key]
            print(key, version["revision"], version["xml"] or "Circuit absent")
        with client.attach(change=detail) as doc:
            print("Current revision", doc.revision)
```

Pass `circuit=name` to get the XML for that definition in each version. A missing definition gives `None`. Compare `after` with `current` to spot a wire added later. The versions record the design only. They cannot restore earlier inputs or clock state.

`client.attach(change=detail)` checks that the same opening of the document is active in the original window and still matches the `current` revision you just read. Start a fresh draft there to preserve later edits. If someone edited again, reread the change. After reopening or disconnecting, copy the record again. A `.circ` file alone carries no workbench history.

The CLI accepts the same reference. Substitute your own ID.

```sh
vibelogisim live change "VL#c0ffee123abc" --json
vibelogisim live change "VL#c0ffee123abc" --circuit main --json
```

## Inspect a copied selection

With access enabled, select a part or wire and press Ctrl+C (⌘C on macOS). Pasting into a conversation gives a reference such as `[main › bit 2 · Cout = 0 · VL#c0ffee123abc]`. A rectangle over blank space captures a location. In interaction mode, focus the canvas and hover over a display to copy the frame without clicking or pausing.

Use the same connection and replace the sample IDs.

```sh
vibelogisim live reference "VL#c0ffee123abc" --image here.png --json
vibelogisim live reference "Compare VL#c0ffee123abc and VL#1ac2f205823f" --json
```

One reference returns an object. Multiple references return an array in text order, including repeats. A missing reference gets an `error` in its own place and exit code 2. Use `--image` with a single reference and a new filename. If no image was captured, `image` is `null`. For `kind == "change"`, [review the edit](#review-a-previous-edit).

```python
from vibelogisim import Project

ref = Project.reference(input("Paste one canvas reference > "))
if ref.get("kind") == "change":
    raise ValueError("Use client.change(text) for a change record")
print(ref["label"], ref["instance"], ref["items"], ref.get("sample"))
if ref["status"] == "current":
    with Project.attach(reference=ref) as doc:
        print("At copy time", doc.referenced["selection"])
        print("At attachment", doc.view["selection"])
```

`root` and `instance` describe the path to `circuit` at copy time. `items` and `bounds` describe the objects and area. Only readings available then appear in `sample.values`. Never infer zero from a missing value.

`Project.reference(text, image="here.png")` accepts a sentence with one reference, the full `VL#` ID or just its 12 lowercase hexadecimal digits. `Project.attach(reference=...)` accepts the text or lookup result and rechecks its origin.

| Status | What to do |
| --- | --- |
| `current` | You can attach to this active revision. The selection, clock and inputs may have changed. |
| `inactive` | Return to the original document before attaching. |
| `changed` | Inspect the stored reference, then check the new circuit and copy again. |

References are cached locally. Closing the document, disabling access or filling the cache can make a new copy necessary.

<a id="让读者回到图中"></a>

## Link back to the circuit

With `example.circ` open, make a [close-up of a wire](projects.md#highlight-a-wire) and a Markdown link to the same location. Creating the link leaves the workbench view in place.

```python
from vibelogisim import Client

with Client() as client, client.attach("example.circ") as doc:
    c = doc.main
    out = c.one("NOT Gate").out
    wires = out.wires
    c.picture("detail.png", highlight=wires, mark=out)
    url = client.location(*wires, mark=out)
    print("[Inverter output]" f"({url})")
```

For a copied wire, attach by reference. This example assumes exactly one selected wire. Follow the original instance path so you reach the right copy of a repeated subcircuit.

```python
from vibelogisim import Client

with Client() as client:
    ref = client.reference(input("Paste one canvas reference > "))
    with client.attach(reference=ref) as doc:
        c = doc.circuit(ref["root"])
        for part_id in ref["instance"]:
            c = c.component(part_id).inside
        wire, = (w for w in c.wires if w.id in ref["selection"])
        print(client.location(wire))
```

Give `client.location(*targets, mark=...)` at least one component, port or wire segment. All must belong to the same document, circuit and instance attached through this client. Make two links to compare two places. You can make pictures of independent files and unapplied drafts. Only attached documents support location links.

Use `client.show(*targets, mark=...)` when someone explicitly asks you to point there immediately. It moves the view and returns a link.

Local links work after the script exits. If a browser offers to view the location in the workbench, click that button. Keep the original document active. The workbench caches the last 128 links. Switching or reopening files, changing a circuit or dependency, or disabling access can invalidate them. A link opens the current diagram. Keep a picture or readings to explain an earlier clock or input state.

## Match a diagram to a reading

After [adding the output](#add-an-output-without-disturbing-existing-wiring), run this in the same workspace. The edit can still be unsaved.

```python
from vibelogisim import Project, Vectors

with Project.attach("example.circ") as doc:
    result = Vectors([
        {"inputs": {"A": bit}, "expected": {"Y": 1 - bit, "Copy": bit}}
        for bit in (0, 1)
    ]).check(doc.main)
    result.assert_passed()
    for row in result.rows:
        print(row.inputs, row.actual)
    doc.picture("verified.png", row=result.rows[0])
```

Each row must set every input in this revision. After you add a pin, an old test may have no measurement. `result.assert_passed()` requires every check to pass. Inspect `failed` for measured mismatches and `unavailable` for rows without measurements.

For a measured row, the renderer starts from a fresh state, applies the row's inputs and verifies the outputs again. A different revision, an unknown output or a mismatch blocks the image. Static and measured pictures both require a new filename.

## Use a one-time connection

Choose this mode for read-only access or individual review of each change. Approving an invitation gives one client access to one open file, including unsaved work, definitions, the selection and the visible instance. External libraries expose only the interfaces used on the page.

`Desktop` can trace wiring, read live signals, run private experiments and offer edits. Only the desktop user can apply and undo proposals. This connection cannot select a file by path, read raw source, save, undo or drive the live clock. The snapshot lacks the drawing data for `circuit.picture()`. It is independent of direct access through `Project.attach()`, which allows multiple programs.

### Start from the desktop

1. Open the file and expand **File → External Connections → One-time Connection**. Select **Python** and copy the launch command.
2. Run the command locally with Python 3.10 or later. Use PowerShell on Windows. Optionally append the path to a trusted script or exported JSON test. Scripts run with your local file permissions.
3. Return to the same window, check the file and approve read-only access for the request you just started. Keep the temporary command private and out of projects and saved configuration.

The command provides `desk` and a read-only `doc` snapshot in the interactive terminal or script. Try this on a circuit with at least one component.

```python
page = desk.inspect()
print(page.circuit, page.view["selection"])
part = doc.circuit(page.circuit).components[0]
print(part.kind, part.location)
```

`part` is the first component. Use `doc.show(part, message="Check this connection")` to offer a location the user can click. The selection changes only on that click. For a subcircuit instance, start at `doc.main` and follow the placements through `.inside`. Take a new snapshot after edits. Use `exit()` to disconnect from the interactive terminal.

### Return a failing case to the canvas

Append the workbench's exported JSON path to the copied Python command. It checks the named circuit in the snapshot, prints the result and sends back the first failure. A script can also save that case.

```python
from vibelogisim import CircuitTest

test = CircuitTest.load("outputs.json")
report = test.check(doc)
if report.failed:
    doc.show(report)
    CircuitTest.from_failure(report).save("first-failure.json")
```

While connected, click the circuit name in the menu. After the script exits, you can still choose **View Cases** if the revision is unchanged. The workbench measures again from the initial state. Click a signal to locate it. Use `doc.show(part, cases=test)` to send more cases for the same circuit. Only short cases fit. You can send them with read-only access. See the [connection protocol](../../apps/workbench/src-tauri/src/external/protocol.md) for limits.

**Copy First Failure** copies one input combination or the sequence through the failing step with its expectation. **Export Cases** saves all checks received. After a fix, rerun them in **Simulation → Circuit Tests → Check Cases**.

### Connect from your Python environment

Select a wire. Under **One-time Connection**, choose **MCP JSON** and copy the temporary configuration. This example checks the trusted executable path before starting the adapter.

```python
import json
from getpass import getpass
from pathlib import Path
from vibelogisim import Desktop

app = Path(input("Absolute path to the desktop executable > "))
server = json.loads(getpass("Paste the one-time MCP JSON > "))["mcpServers"]["vibe_logisim"]
args = server["args"]
if Path(server["command"]) != app or len(args) != 2 or args[0] != "--mcp":
    raise ValueError("Check the workbench and executable path")

with Desktop.connect(app, args[1]) as desk:
    page = desk.inspect()
    print(page.circuit, page.dirty, page.view["selection"])
    for item in page.all_items():
        print(item["id"], item["kind"])
    trace = page.connections()
    print(trace["pageWidthConflictCount"])
    for contact in trace["items"]:
        if contact["kind"] == "contact":
            print(contact)
```

`Desktop.connect(app, invitation, approval_timeout=300)` waits for desktop approval through the app's `--mcp` adapter. The invitation expires in five minutes and works once. Approve the request in the original window. Generate a new one after rejection, disconnection, switching files, Save As or reopening.

### Trace a connection and read a frame

Run the following examples while `desk` is connected. Use the interactive session or put the code inside the `Desktop.connect()` block.

- `desk.inspect()` reads the current definition. Use `desk.inspect("sub")` for another name in `page.circuits`. `page.items` defaults to the first 40 items. `page.all_items()` fetches all pages of the same snapshot. Try `desk.inspect(limit=10)` if a page exceeds 64 KiB.
- `page.connections(["w0"])` traces bits from 1 to 16 component or wire IDs. Omit the IDs to trace the selection. If `trace["next"]` is present and non-null, continue with `page.connections(trace["ids"], offset=trace["next"])`. Within a snapshot, contacts on the same `net` are connected.
- `page.signals()` reads one frame for the visible instance. You can pass component IDs. A missing live frame gives `available=False`. Separate reads can fall on different ticks.

IDs belong to one definition and snapshot. On `SDKError.code == "STALE"`, call `desk.inspect()` again and identify the objects and contacts anew. Undo can return to a previous revision with a different snapshot. The SDK never resubmits an old proposal automatically.

### Test an unsaved circuit

Use `desk.inspect().signals()` for the live state. A private experiment on `desk.snapshot()` starts at power-on with its own inputs and clock. The function below also works on a file project or draft.

Assume a 4-bit input `D`, a 4-bit output `Q` and a 1-bit input pin named `Clock`. Check that the register captures 6 on the rising edge and holds it while the input changes to 9.

```python
def check_register(doc):
    with doc.simulate() as run:
        run.set(D=6, Clock=0)
        rising = run.set(Clock=1)
        held = run.set(D=9)
        for sample in (rising, held):
            if sample.bits("Q") != "0110":
                return sample.failure("Q", expected=6)

with desk.snapshot() as doc:
    failure = check_register(doc)
    if failure:
        print(failure.port(doc), failure.actual)
        print(failure.replay(doc, limit=0).bits("Q"))
```

Here `Clock` is an ordinary input pin. Each `set()` applies a simultaneous batch, settles and consumes zero ticks. Both samples are at T0. Replay still applies all three batches in order. With a clock component, use `run.tick()` or wait with `run.until_change("Q", limit=1000)`.

- `doc.main` and `doc.simulate()` start from the file's main circuit, even when a subcircuit is visible. Run a definition alone with `doc.simulate("cell")`. Observe one instance from the main circuit with `observe={"Q": doc.main.one("cell", label="U1").inside.pin("Q")}`.
- The snapshot is read-only. `doc.path` is `None`. Attributes include only permitted fields such as button labels and keys. `component.library` gives a source category, or `None` for local subcircuits. `circuit.width_errors` lists positions and conflicting widths. Port reads fetch wiring as needed.
- Each connection allows two simultaneous experiments. Each can have 128 drives and 128 observations, up to 32 levels deep. A call to `tick()`, `until()` or `until_change()` can advance up to 65,536 ticks. Closing a snapshot ends its runs and leaves the connection open.
- Existing objects and samples retain their old values. If later requests return `STALE`, take a new snapshot and select fresh objects. The SDK never switches to a disk copy automatically.

### Propose a wiring change

Start with a single horizontal wire from input `A` at `(100, 100)` to output `Y` at `(200, 100)`. Check both input values and a transition.

```python
page = desk.inspect()
vectors = [{"inputs": {"A": n}, "expected": {"Y": n}} for n in (0, 1)]
print(page.check_vectors(vectors)["passed"])
output = next(item for item in page.all_items()
              if item.get("attributes", {}).get("label") == "Y")
sequence = {
    "ticks": 1,
    "inputs": {"A": 0},
    "events": [{"input": "A", "tick": 1, "value": 1}],
    "watches": [{"component": output["id"], "port": 0,
                 "expected": [{"tick": 1, "value": 1}]}],
}
print(page.check_timing(sequence)["status"])
```

Each vector starts from the initial state. The timing check starts there once and runs continuously. Tick zero precedes the first clock step. Later steps advance the clock, apply input events in order, then sample. These checks leave the live inputs and clock alone.

In the same session, enable proposals in the window. Read the page again and propose moving the wire down. Pass the same vectors so the workbench can compare both versions.

```python
input("Enable proposals in the workbench, then press Enter")
page = desk.inspect()
wire, = [item for item in page.all_items() if item["kind"] == "wire"]
receipt = page.propose(
    "Move the wire down three grid steps to make room for a label",
    remove_wires=[wire["id"]],
    wires=[[(100, 100), (100, 130), (200, 130), (200, 100)]],
    vectors=vectors,
)
input("Review and accept or decline the change, then press Enter")
progress = desk.inspect().proposals
last = progress.get("last")
if last and last["id"] == receipt["id"]:
    print(last["state"])
```

**Stay connected during review.** `propose()` returns a `pending` receipt. Only one proposal can wait at a time. Disconnecting withdraws it. The desktop user can review it while a simulation runs. Before applying, the workbench checks permission, the target and the reviewed run.

Timing changes can reset state and waveforms. Running clocks resume and paused clocks stay paused. The desktop save policy applies. If `autoSaveOnApproval` and `hadUnsavedChanges` are both true, approval also saves earlier unsaved edits in this file.

A proposal targets the visible definition. Add or remove wires or change supported attributes with `attributes=[{"component": component_id, "values": {"label": "A"}}]`. Supply `vectors` and `sequence` for before-and-after checks. See [proposal parameters and limits](../../apps/workbench/src-tauri/src/external/protocol.md).

### Replace one input source

Suppose the visible circuit has inputs `A` and `B`, and `Y` follows `A`. Enable proposals, then ask the workbench to reconnect `Y` to `B`. It locates the branch, routes it and compares the bit connections. To run your own tests first, skip to [Preview a change](#preview-a-change).

```python
with desk.snapshot() as doc:
    page = desk.inspect()
    circuit = doc.circuit(page.circuit)
    receipt = page.replace_input(
        circuit.pin("Y")[0], circuit.pin("B").out,
        reason="Drive Y from B and preserve the other connections to A",
        vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
                 for a in (0, 1) for b in (0, 1)],
    )
input("Accept or decline the proposal in the workbench, then press Enter")
```

For a `Port`, the SDK verifies the connection, snapshot, document, dependencies, revision and circuit definition. Ports reached through `.inside` are for observation. To edit a shared definition, switch to it in the workbench and take a fresh snapshot.

Alternatively, use `(component ID, port index)` pairs from the current page. These addresses carry no snapshot identity. Here `receiver` and `driver` are the corresponding `kind == "port"` records from one `page.connections()` result.

```python
receipt = page.replace_input(
    (receiver["component"], receiver["port"]),
    (driver["component"], driver["port"]),
    reason="Drive Y from B and preserve the other connections to A",
    vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
             for a in (0, 1) for b in (0, 1)],
)
input("Accept or decline the proposal in the workbench, then press Enter")
```

Each replacement is a single proposal. It cannot include manual wiring or attribute changes. The workbench rejects a change if it cannot verify the direction, branch or bit width. If an older workbench lacks this operation, upgrade and reconnect.

### Preview a change

For the same one-bit circuit with `Y` still connected to `A`, enable proposals and use `preview_input()`. Check all four combinations on both versions. This sends the change for review only if the original follows `A` and the candidate follows `B`.

```python
def outputs(doc, name):
    with doc.circuit(name).simulate() as run:
        return [run.set(A=a, B=b).read("Y") for a in (0, 1) for b in (0, 1)]

with desk.snapshot() as original:
    page = desk.inspect()
    circuit = original.circuit(page.circuit)
    before = outputs(original, page.circuit)
    with page.preview_input(
        circuit.pin("Y")[0], circuit.pin("B").out,
        reason="Drive Y from B and preserve the other connections to A",
        vectors=[{"inputs": {"A": a, "B": b}, "expected": {"Y": b}}
                 for a in (0, 1) for b in (0, 1)],
    ) as candidate:
        after = outputs(candidate, page.circuit)
        if before != [0, 0, 1, 1] or after != [0, 1, 0, 1]:
            raise ValueError((before, after))
        receipt = candidate.propose()

input("Review and accept or decline the proposal, then press Enter")
```

For wire or attribute changes, `page.preview()` accepts the same arguments as `page.propose()`. Use `candidate.main` for the main circuit or `candidate.circuit(name)` for any definition in the file. Select components, ports and fragments again on the candidate. Use `tick()` or `until_change()` for longer experiments. Both versions share two experiment slots. The live simulation continues independently.

A connection can hold one private candidate or one pending proposal. Leaving the block discards an unsubmitted candidate and its experiments. Calling `candidate.propose()` once submits the tested change and ends the candidate. Keep the connection open until the desktop user decides. The workbench independently runs the supplied `vectors` and `sequence` for review. Report your script's own checks separately.

Switching circuits or instances, editing or saving the file, revoking permission or disconnecting invalidates the candidate. Take a fresh snapshot before trying again. An older workbench that returns `UNSUPPORTED` sends nothing for review.
