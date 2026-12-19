/**
 * The circuit tools as the model sees them: name, label (shown in the
 * conversation), description and JSON Schema (the arguments are validated
 * against it). A description says what the tool does, takes and returns;
 * behaviour lives in the handler modules. `path` is relative to the open
 * folder; omitted, a tool works on the current document (the one last opened
 * or created this turn, else the one the user is looking at).
 */
export type ToolName =
  | "open_circuit"
  | "create_circuit"
  | "define_circuit"
  | "inspect_circuit"
  | "render_circuit"
  | "describe_component"
  | "synthesize_logic"
  | "place_component"
  | "set_attributes"
  | "connect"
  | "move_components"
  | "delete_objects"
  | "simulate_circuit"
  | "trace_circuit"
  | "undo_edit"
  | "read_observation";

export interface ToolSpec {
  name: ToolName;
  /** Chinese label the conversation shows for this activity. */
  label: string;
  description: string;
  parameters: Record<string, unknown>;
}

const str = (description?: string) => ({
  type: "string",
  ...(description ? { description } : {}),
});
const int = (extra: Record<string, unknown> = {}) => ({
  type: "integer",
  ...extra,
});
const bool = { type: "boolean" };
const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
  description?: string,
) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
  ...(description ? { description } : {}),
});
const array = (items: unknown, maxItems?: number, description?: string) => ({
  type: "array",
  items,
  ...(maxItems ? { maxItems } : {}),
  ...(description ? { description } : {}),
});
const map = (values: unknown, description?: string) => ({
  type: "object",
  additionalProperties: values,
  ...(description ? { description } : {}),
});

const PATH = str();
const CIRCUIT = str();
const COORDINATE = int({ multipleOf: 10 });
const LOCATION = object({ x: COORDINATE, y: COORDINATE }, ["x", "y"]);
const ATTRIBUTES = map(
  str(),
  "Native editable attribute names and values, only those that differ from the defaults. describe_component reports their names, allowed values and read-only status.",
);
const PART = object(
  {
    factory: str("Native component name, or a definition of this file."),
    library: str(
      'Library id; "" for a definition of this file; omit when the name is unique.',
    ),
    location: LOCATION,
    attributes: ATTRIBUTES,
  },
  ["factory", "location"],
);
const PORT = object({ component: str(), port: int() }, ["component", "port"]);
const UNSIGNED = int();
const IDS = array(str(), 2048);
const PAGE = {
  maxBytes: int({ minimum: 1024, maximum: 32000 }),
  cursor: str(),
};
export const TOOL_SPECS: Record<ToolName, ToolSpec> = {
  open_circuit: {
    name: "open_circuit",
    label: "打开电路",
    description:
      "Open a .circ file of the folder (or switch to it when it is open) and make it the current document. Returns its id, revision, libraries and definitions with their component and wire counts.",
    parameters: object({ path: PATH, circuit: CIRCUIT }, ["path"]),
  },
  create_circuit: {
    name: "create_circuit",
    label: "新建电路",
    description:
      "Create a .circ file with one empty definition named main (the parent directory must exist), open it and make it the current document.",
    parameters: object({ path: PATH }, ["path"]),
  },
  define_circuit: {
    name: "define_circuit",
    label: "管理电路定义",
    description:
      "Add, rename or remove definitions of a file, set its main one, or enable a missing built-in library via addLibrary. A definition used as a subcircuit cannot be removed. Returns the definitions afterwards.",
    parameters: object({
      path: PATH,
      addLibrary: { type: "string", enum: ["TTL", "Wiring", "Gates"] },
      add: array(str(), 32),
      rename: array(object({ from: str(), to: str() }, ["from", "to"]), 32),
      remove: array(str(), 32),
      main: str(),
    }),
  },
  inspect_circuit: {
    name: "inspect_circuit",
    label: "查看电路",
    description:
      "Read one definition as the native Logisim runtime loads it, one view per call. No filter: bounds, counts, pins, tunnels, state elements, width conflicts and a first page of components. componentIds: those parts' attributes with allowed values and their ports with position, width, direction and bit nets. componentDirectory: every part, a page per call. portConnections: what the listed ports connect to. includeWires: wire ids and geometry, paged by wireOffset and wireLimit. layoutReview: read-only geometric readability measures and their nonzero counts; heuristic review candidates, not a guarantee of visual quality.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      componentIds: array(str(), 64),
      componentDirectory: object(PAGE),
      portConnections: object(
        {
          ports: array(
            object({ componentId: str(), port: int() }, [
              "componentId",
              "port",
            ]),
            24,
          ),
          ...PAGE,
        },
        ["ports"],
      ),
      includeWires: bool,
      wireOffset: int(),
      wireLimit: int({ minimum: 1, maximum: 256 }),
      layoutReview: object({}),
    }),
  },
  render_circuit: {
    name: "render_circuit",
    label: "查看电路图面",
    description:
      "Render one definition as a PNG image, fitted to its contents unless a viewport is given. Returns the image and its viewport.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      viewport: object(
        {
          x: int(),
          y: int(),
          width: int({ minimum: 1 }),
          height: int({ minimum: 1 }),
          scale: { type: "number", minimum: 0.05, maximum: 32 },
        },
        ["x", "y", "width", "height", "scale"],
      ),
    }),
  },
  describe_component: {
    name: "describe_component",
    label: "查阅原生元件",
    description:
      "Omit tool to list this file's available component names and library ids. With tool, return native attributes with allowed values and editable status, body bounds and ports relative to the anchor. With attributes, return that configuration; unsupported attributes are rejected with the native explanation.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      tool: str("Native component name, or a definition of this file."),
      library: PART.properties.library,
      attributes: map(str()),
    }),
  },
  synthesize_logic: {
    name: "synthesize_logic",
    label: "生成组合逻辑",
    description:
      "Read, compare, preview or apply combinational logic. Compare checks current outputs against supplied expectations without edits. Reports counts and up to three failing input combinations. For each output, unreached counts specified cells no input can exercise and unconstrained counts x cells that may take either value. feedback warns that independent test vectors may differ from live simulation. Unreachable and unconstrained cases do not count toward checked values. Read lists usable one-bit inputs, reusable signals (single-driver tunnels or connected outputs), available outputs and protected connections. Preview fills isolated outputs or a blank sheet, checks every external input combination against the specification and previous outputs, and returns a drawing, checks and a single-use previewId. Apply takes that previewId on the same definition and revision, as one undoable edit. Preview checks the supplied logic, so also test the intended behavior independently.",
    parameters: object(
      {
        path: PATH,
        circuit: CIRCUIT,
        action: {
          type: "string",
          enum: ["read", "compare", "preview", "apply"],
        },
        inputs: array(
          str(),
          10,
          "Compare or preview. External inputs or signal names, first most significant. Omit outputs assigned by this request. Use [] for constants.",
        ),
        outputs: array(
          object(
            {
              name: str(
                "Compare an existing output. Preview an available output or a new name on a blank definition.",
              ),
              expression: str(
                "Use input names, 0, 1, !, &, ^, | and parentheses. In an all-expression request later equations can reference earlier outputs. Preview wires those references and reports sharedOutputs. Compare uses earlier expected values.",
              ),
              column: str(
                "One character per binary row in ascending order: 0, 1 or x (unconstrained).",
              ),
            },
            ["name"],
          ),
          8,
          "Compare or preview. Supply exactly one expression or column per output.",
        ),
        twoInputOnly: {
          ...bool,
          description: "Preview only. Limit multi-input gates to two inputs.",
        },
        nandOnly: {
          ...bool,
          description: "Preview only. Use NAND for all logic gates.",
        },
        previewId: str(
          "Apply only. Use the previewId from the reviewed candidate.",
        ),
      },
      ["action"],
    ),
  },
  place_component: {
    name: "place_component",
    label: "放置元件",
    description:
      "Place components or subcircuit instances with their anchors at grid points; each is addressable as c<x>_<y> at once. Negative coordinates are allowed. Use m for each minus sign in an id, e.g. (-30,20) gives cm30_20. Stock Logisim may clip parts above or left of the origin. Validation failure identifies the offending edit and places nothing; correct it and resubmit the batch.",
    parameters: object(
      { path: PATH, circuit: CIRCUIT, components: array(PART, 80) },
      ["components"],
    ),
  },
  set_attributes: {
    name: "set_attributes",
    label: "修改元件属性",
    description:
      'Change component attributes: width, label, facing, trigger, value, select bits, ROM/RAM "contents" (Logisim hex image text) and so on.',
    parameters: object(
      {
        path: PATH,
        circuit: CIRCUIT,
        edits: array(
          object({ componentId: str(), attributes: ATTRIBUTES }, [
            "componentId",
            "attributes",
          ]),
          240,
        ),
      },
      ["edits"],
    ),
  },
  connect: {
    name: "connect",
    label: "连接电路",
    description:
      "Wire ports together. Each connection draws one orthogonal wire joining the two ports' nets, branching from either net's wires, around bodies, touching no other net's ports or wire ends and crossing other wires only at right angles. Ports already on one net are skipped and ports of different widths refused; NO_ROUTE draws nothing. wires draws polylines as given (an end on a port or wire joins it). removeWireIds and additions are applied first, as a separate edit.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      removeWireIds: array(str(), 512),
      additions: array(PART, 80),
      connections: array(object({ from: PORT, to: PORT }, ["from", "to"]), 240),
      wires: array(
        object(
          {
            points: array(
              object({ x: COORDINATE, y: COORDINATE }, ["x", "y"]),
              64,
            ),
          },
          ["points"],
        ),
        240,
        "Polylines of horizontal and vertical segments, one point per corner.",
      ),
    }),
  },
  move_components: {
    name: "move_components",
    label: "调整电路布局",
    description:
      "Move components, either to final positions (positions) or all by one delta (componentIds + delta), as Logisim's select tool moves them: a moved port keeps what it touched connected through wires stretched or added around other parts, and a port dropped onto a wire or another port connects there. A port with no route back is left unconnected; the reply lists those places (before the move) in unconnected. Ids change with the position: a part moved to (x,y) is now c<x>_<y>, with m for each minus sign.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      positions: array(
        object({ componentId: str(), x: COORDINATE, y: COORDINATE }, [
          "componentId",
          "x",
          "y",
        ]),
        240,
      ),
      componentIds: IDS,
      delta: LOCATION,
    }),
  },
  delete_objects: {
    name: "delete_objects",
    label: "删除对象",
    description:
      "Delete components and wire segments by id. A deleted component's wires stay unless listed.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      componentIds: IDS,
      wireIds: array(str(), 512),
    }),
  },
  simulate_circuit: {
    name: "simulate_circuit",
    label: "检查输入输出",
    description:
      "Propagate input vectors through one definition in an isolated runtime, each from fresh state, and compare the output pins named in expected. Pins are addressed by label. Not the user's live simulation.",
    parameters: object({
      path: PATH,
      circuit: CIRCUIT,
      vectorsFile: str(
        "Folder-relative path to a JSON array of 1–1024 test vectors. Use instead of vectors.",
      ),
      vectors: array(
        object({ inputs: map(UNSIGNED), expected: map(UNSIGNED) }, ["inputs"]),
        1024,
      ),
    }),
  },
  trace_circuit: {
    name: "trace_circuit",
    label: "观察时钟执行",
    description:
      "Trace a fresh isolated run, sampling watched ports at ticks 0..ticks. Set inputs by pin label. Use outputPins for labeled outputs across edits, watches for current component ports, or both. For exact clocks use inputClocks with firstRiseTick and cycles. At each tick apply clock events, then inputEvents in list order, then buttonEvents in list order. Each event settles separately before the single sample. Set data before the edge. program preloads ROM and resetButton pulses before tick 0. stimulus reports scheduled edges and same-tick order; check samples for observed values. Page with rowStart and rowLimit.",
    parameters: object(
      {
        path: PATH,
        circuit: CIRCUIT,
        ticks: int({
          minimum: 1,
          maximum: 10000,
          description:
            "Required unless using traceFile, recheck or listChecks.",
        }),
        traceFile: str(
          "Folder-relative UTF-8 JSON file (up to 1 MiB) with ticks, outputPins, expected and optional inputs, inputClocks, inputEvents. Only path, circuit, rowStart and rowLimit (default 1) may accompany traceFile. Keep this file unchanged for recheck.",
        ),
        recheck: str(
          "Use a previous checks.id from this conversation to repeat its exact stimulus and expected outputs after editing the same document and definition. Returns checks.comparison with retained, fixed, regressed and stillFailing point counts. Only path, circuit, rowStart and rowLimit (default 1) may accompany recheck.",
        ),
        listChecks: {
          ...bool,
          description:
            "Set true to find previousChecks IDs in this conversation for the same document and definition, newest first. Does not run a trace. Only path, circuit, rowStart (default 0) and rowLimit (1–8) may accompany it. Select the intended revision before using recheck.",
        },
        inputs: map(UNSIGNED),
        inputClocks: array(
          object(
            {
              name: str(),
              firstRiseTick: int({ minimum: 1, maximum: 9999 }),
              cycles: int({ minimum: 1, maximum: 3000 }),
              firstTick: int({ minimum: 0 }),
              lastTick: int(),
              highTicks: int({ minimum: 1 }),
              lowTicks: int({ minimum: 1 }),
            },
            ["name"],
            "Use firstRiseTick + cycles together with initial input 0. Each pulse rises at firstRiseTick + n*(highTicks+lowTicks), then falls after highTicks. Both durations default to 1. All falling edges must fit. Each pulse uses two of 6000 events shared with inputs, buttons and program words. Omit firstTick and lastTick. Without the pair, legacy timing repeats the initial level at firstTick (default 1) and may skip a rise.",
          ),
          16,
        ),
        inputEvents: array(
          object({ tick: int(), name: str(), value: UNSIGNED }, [
            "tick",
            "name",
            "value",
          ]),
          1000,
        ),
        buttonEvents: array(
          object({ component: str(), tick: int(), pressed: bool }, [
            "component",
            "tick",
            "pressed",
          ]),
          1000,
        ),
        resetButton: str(),
        outputPins: array(
          str(),
          24,
          "Exact, unique output Pin labels in this definition. Resolved again on each call, including after edits. Use outputPins or watches or both, up to 24 total.",
        ),
        expected: {
          ...array(
            object(
              {
                tick: int({ minimum: 0, maximum: 10000 }),
                values: map(int({ minimum: 0, maximum: 4294967295 })),
              },
              ["tick", "values"],
            ),
            10001,
            "Independent expected output values by tick (0..ticks, one row per checked tick). Use exact outputPins labels and unsigned values. checks covers every requested point before paging and reports up to eight issues. completed alone only means the run finished.",
          ),
          minItems: 1,
        },
        watches: array(
          object({ name: str(), component: str(), port: int() }, [
            "component",
            "port",
          ]),
          24,
          "Specific component ports. Inspect again after edits because a component ID can be reused. name only labels the sample.",
        ),
        rowStart: int(),
        rowLimit: int({ minimum: 1, maximum: 256 }),
        program: object({ component: str(), words: array(UNSIGNED, 4096) }, [
          "component",
          "words",
        ]),
      },
      [],
      "Set ticks for a new trace. A completed check using only pin inputs can return checks.id for recheck.",
    ),
  },
  undo_edit: {
    name: "undo_edit",
    label: "撤销修改",
    description:
      "Undo the latest edit of a document, yours or the user's. An editing call is one edit; connect with removeWireIds or additions is two. Returns the title of what was undone.",
    parameters: object({ path: PATH }),
  },
  read_observation: {
    name: "read_observation",
    label: "读取留存观察",
    description:
      "List the moments the user kept from live simulation of a document, or read one by observationId: its revision, instance path, clock state, watched signals and a page of component states.",
    parameters: object({
      path: PATH,
      observationId: str(),
      componentIds: array(str(), 16),
      offset: int(),
      limit: int({ minimum: 1, maximum: 16 }),
    }),
  },
};
