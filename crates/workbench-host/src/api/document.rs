//! Documents: the files open in the workspace and everything done to one of
//! them — editing, observation, rendering, checks, packaging and history.
use super::{Effect::*, Meta};
use crate::{
    Host, Reply, Result,
    app::diagnostics::Stage,
    documents::{
        history::Action,
        logic::pin_names,
        mouse,
        movement::Move,
        picture, project_info,
        verification::{ButtonEvent, CheckEngine, InputEvent, TestVector, TracePlan, TraceWatch},
    },
    value,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use vibe_circuit_document::{
    BuiltinLibrary, Document, DocumentChange, DocumentView, Edit, EditOutcome, Point, button,
    display,
};
use vibe_logisim_runtime::{ConnectionSeeds, SymbolSource, Viewport, timing};

/// The objects a gesture leaves selected.
#[derive(Debug, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub components: Vec<String>,
    pub wires: Vec<String>,
}

/// What an edit, undo or redo returns: the view change (only the circuits it
/// changed) plus what the canvas selects afterwards and the history title.
#[derive(Debug, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    pub change: DocumentChange,
    pub revision: String,
    pub noop: bool,
    pub title: String,
    pub circuit: String,
    pub changed_circuits: Vec<String>,
    pub selection: Selection,
    /// Where a move left an end unconnected: the end touched something
    /// there and Logisim's move gesture found no route back to it (the
    /// end's place before the move). Empty for other edits.
    pub unconnected: Vec<Point>,
}

/// What Logisim's move gesture does when objects move by an offset, on the
/// revision the drag started from: the wires it takes out, the segments it
/// adds, and where it leaves an end unconnected (as in `EditResult`). What
/// the canvas draws while dragging.
#[derive(Debug, Serialize, ts_rs::TS)]
pub struct MovePreview {
    pub removed: Vec<String>,
    pub added: Vec<Segment>,
    pub unconnected: Vec<Point>,
}

#[derive(Debug, Serialize, ts_rs::TS)]
pub struct Segment {
    pub from: Point,
    pub to: Point,
}

/// One kind of component the window draws: a component's library (none or
/// empty for the file's circuits), name and complete attributes, as the
/// document has them.
#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct SymbolKey {
    #[serde(default)]
    #[ts(optional)]
    pub library: Option<String>,
    pub name: String,
    pub attributes: BTreeMap<String, String>,
}

/// A traced click: every component with an end within `radius` of it.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, ts_rs::TS)]
pub struct ConnectionPoint {
    pub x: i32,
    pub y: i32,
    pub radius: f64,
}

/// ROM component id and the words loaded into it before a trace.
#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct TraceProgramInput {
    pub component: String,
    pub words: Vec<u32>,
}

/// A plain entry id restores its recorded result. The desktop uses the
/// reviewed form to bind the selected side and file write scope. Its object
/// shape prevents an older host from silently restoring the other side.
#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(untagged)]
pub enum HistoryTarget {
    Recorded(String),
    Reviewed {
        id: String,
        before: bool,
        path: Option<PathBuf>,
        automatic: bool,
    },
}

impl HistoryTarget {
    pub(crate) fn entry(&self) -> &str {
        match self {
            Self::Recorded(id) | Self::Reviewed { id, .. } => id,
        }
    }
    pub(crate) fn before(&self) -> bool {
        matches!(self, Self::Reviewed { before: true, .. })
    }
    pub(crate) fn title(&self) -> &'static str {
        if self.before() {
            "恢复到修改前"
        } else {
            "恢复历史版本"
        }
    }
}

#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum DocumentRequest {
    /// The open documents, the active one, the folder and the runtime. With
    /// `summary` the documents come without their circuits' content.
    Status {
        #[serde(default)]
        #[ts(optional)]
        summary: Option<bool>,
    },
    Open {
        path: PathBuf,
    },
    New {
        name: String,
    },
    Import {
        name: String,
        xml: String,
    },
    /// The document's whole view; with `circuits`, its fields and only those
    /// definitions' content (a `DocumentChange` at the document's revision;
    /// `[]` for the fields alone), which is what one tool call needs.
    Read {
        id: String,
        #[serde(default)]
        #[ts(optional)]
        circuits: Option<Vec<String>>,
    },
    Activate {
        id: String,
    },
    Source {
        id: String,
        #[serde(default)]
        #[ts(optional)]
        revision: Option<String>,
    },
    SourceStatus {
        id: String,
    },
    Reload {
        id: String,
        revision: String,
        source_revision: String,
        #[serde(default)]
        discard: bool,
    },
    Close {
        id: String,
        revision: String,
        #[serde(default)]
        discard: bool,
    },
    Save {
        id: String,
        revision: String,
        #[serde(default)]
        #[ts(optional)]
        path: Option<PathBuf>,
        #[serde(default)]
        #[ts(optional)]
        target_revision: Option<String>,
    },
    SaveTarget {
        path: PathBuf,
    },
    Edit {
        id: String,
        revision: String,
        circuit: String,
        edit: Edit,
    },
    /// What releasing a drag would do to the wires (see `MovePreview`);
    /// the release itself is an `edit` move.
    MovePreview {
        id: String,
        revision: String,
        circuit: String,
        ids: Vec<String>,
        delta: Point,
    },
    Undo {
        id: String,
        revision: String,
    },
    Redo {
        id: String,
        revision: String,
    },
    Observe {
        id: String,
        revision: String,
        circuit: String,
    },
    /// Observes what `edit replace` with this whole-file XML would make of
    /// the revision, without applying it; same reply as `observe`.
    ObserveXml {
        id: String,
        revision: String,
        circuit: String,
        xml: String,
    },
    /// Observe a proposed batch without changing the document or its history.
    ObserveEdits {
        id: String,
        revision: String,
        circuit: String,
        edits: Vec<Edit>,
    },
    /// The vector picture of each kind and the circuit's width conflicts
    /// (`crates/logisim-runtime/README.md`, Symbols), as the worker's JSON.
    Symbols {
        id: String,
        revision: String,
        circuit: String,
        symbols: Vec<SymbolKey>,
    },
    /// The connections of chosen objects of a circuit, for the canvas's
    /// connection panel and signal tracing: the bit nets the components and
    /// wires are on, every component end on them, and the wire
    /// bundles and wires they pass through (`crates/logisim-runtime/README.md`,
    /// Connections), as the worker's JSON `{focus}`.
    Connections {
        id: String,
        revision: String,
        circuit: String,
        #[serde(default)]
        components: Vec<String>,
        #[serde(default)]
        wires: Vec<String>,
        #[serde(default)]
        #[ts(optional)]
        point: Option<ConnectionPoint>,
    },
    /// Read one optional built-in group without modifying the open file.
    BuiltinCatalog {
        id: String,
        revision: String,
        circuit: String,
        library: BuiltinLibrary,
    },
    /// The native template and vector picture for a palette-only part.
    BuiltinTemplate {
        id: String,
        revision: String,
        circuit: String,
        library: BuiltinLibrary,
        name: String,
        #[serde(default)]
        attributes: BTreeMap<String, String>,
    },
    Template {
        id: String,
        revision: String,
        circuit: String,
        #[serde(default)]
        #[ts(optional)]
        library: Option<String>,
        name: String,
        #[serde(default)]
        #[ts(optional)]
        attributes: Option<BTreeMap<String, String>>,
    },
    Properties {
        id: String,
        revision: String,
        circuit: String,
        component: String,
    },
    Catalog {
        id: String,
        revision: String,
        circuit: String,
    },
    /// Renders the circuit at the given viewport, or fitted to its contents
    /// when any of the five numbers is missing. As in Simulate, Trace and
    /// LogicRead/Compare/Preview, pin_names optionally binds unlabelled
    /// Wiring pins by component id for this request alone. A LogicPreview
    /// includes those labels in the patch shown for explicit approval.
    Render {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
        #[serde(default)]
        #[ts(optional)]
        x: Option<i32>,
        #[serde(default)]
        #[ts(optional)]
        y: Option<i32>,
        #[serde(default)]
        #[ts(optional)]
        width: Option<u32>,
        #[serde(default)]
        #[ts(optional)]
        height: Option<u32>,
        #[serde(default)]
        #[ts(optional)]
        scale: Option<f64>,
    },
    /// Runs 1–1024 input vectors through a circuit of the given revision in a
    /// separate runtime, each from fresh state, and compares the output pins
    /// named in `expected`. Isolated from the live run: it neither reads nor
    /// changes what the user sees.
    Simulate {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
        vectors: Vec<TestVector>,
        // Auto tries the Rust evaluator and falls back as one complete batch.
        // Omit to retain the original runtime and response shape.
        #[serde(default)]
        #[ts(optional)]
        engine: Option<CheckEngine>,
    },
    /// Runs a circuit of the given revision for a number of clock ticks in a
    /// separate runtime from fresh state, applying the stimulus at its ticks
    /// and sampling the watched ports after every tick. Isolated like
    /// `simulate`.
    Trace {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
        ticks: u32,
        #[serde(default)]
        inputs: BTreeMap<String, u32>,
        #[serde(default)]
        events: Vec<InputEvent>,
        #[serde(default)]
        buttons: Vec<ButtonEvent>,
        #[serde(default)]
        #[ts(optional)]
        reset: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        program: Option<TraceProgramInput>,
        watches: Vec<TraceWatch>,
        // Optional fast path. Omit to keep the original trace protocol.
        #[serde(default)]
        #[ts(optional)]
        engine: Option<CheckEngine>,
    },
    LogicRead {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
    },
    LogicCompare {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
        draft: crate::LogicDraft,
    },
    LogicPreview {
        id: String,
        // Populate a new, independent page instead of wiring the current
        // circuit. The preview token remains bound to the original page.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        new_circuit: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pin_names: Option<BTreeMap<String, String>>,
        revision: String,
        circuit: String,
        draft: crate::LogicDraft,
    },
    LogicRender {
        id: String,
        revision: String,
        circuit: String,
        preview_id: String,
        row: usize,
        before: bool,
    },
    LogicApply {
        id: String,
        revision: String,
        circuit: String,
        preview_id: String,
    },
    InterfaceRead {
        id: String,
        revision: String,
        circuit: String,
    },
    InterfacePreview {
        id: String,
        revision: String,
        circuit: String,
        draft: vibe_circuit_document::SymbolDraft,
    },
    InterfaceApply {
        id: String,
        revision: String,
        circuit: String,
        preview_id: String,
        draft: vibe_circuit_document::SymbolDraft,
    },
    InterfaceRender {
        id: String,
        revision: String,
        preview_id: String,
        circuit: String,
    },
    ProjectInfo {
        id: String,
        revision: String,
    },
    /// Stage a local image for this open document. The edit introducing
    /// its relative reference still has to be applied separately.
    ImportDisplayImage {
        id: String,
        revision: String,
        data: String,
    },
    ReadDisplayImage {
        id: String,
        revision: String,
        path: String,
    },
    WriteArtwork {
        id: String,
        revision: String,
        stamp: String,
        expected: Option<String>,
        artwork: String,
    },
    ProjectExport {
        id: String,
        revision: String,
        #[serde(default)]
        #[ts(optional)]
        path: Option<PathBuf>,
        #[serde(default)]
        #[ts(optional)]
        expected_revision: Option<String>,
        // Explicitly selected data. No local permissions are exported.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        panel: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        artwork: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        native_display: Option<bool>,
    },
    ProjectExportTarget {
        path: PathBuf,
    },
    HistoryList {
        id: String,
    },
    HistoryReview {
        id: String,
        revision: String,
        entry: String,
        mode: String,
    },
    HistoryPreview {
        id: String,
        revision: String,
        entry: String,
        mode: String,
        circuit: String,
        candidate: bool,
    },
    /// Replace the entire document with one immutable side of a history
    /// entry. Uses the current path, keeping relative library references.
    HistoryRestore {
        id: String,
        revision: String,
        entry: HistoryTarget,
    },
}

impl DocumentRequest {
    pub(crate) const OPS: &[&str] = &[
        "status",
        "open",
        "new",
        "import",
        "read",
        "activate",
        "source",
        "sourceStatus",
        "reload",
        "close",
        "save",
        "saveTarget",
        "edit",
        "movePreview",
        "undo",
        "redo",
        "observe",
        "observeXml",
        "observeEdits",
        "symbols",
        "connections",
        "builtinCatalog",
        "builtinTemplate",
        "template",
        "properties",
        "catalog",
        "render",
        "simulate",
        "trace",
        "logicRead",
        "logicCompare",
        "logicPreview",
        "logicRender",
        "logicApply",
        "interfaceRead",
        "interfacePreview",
        "interfaceApply",
        "interfaceRender",
        "projectInfo",
        "importDisplayImage",
        "readDisplayImage",
        "writeArtwork",
        "projectExport",
        "projectExportTarget",
        "historyList",
        "historyReview",
        "historyPreview",
        "historyRestore",
    ];
    pub(crate) fn meta(&self) -> Meta {
        match self {
            // The runtime reads status to resolve the open folder and file facts.
            Self::Status { .. }
            | Self::Read { .. }
            | Self::Source { .. }
            | Self::SourceStatus { .. }
            | Self::SaveTarget { .. } => Meta::new(Read).agent(),
            Self::Open { .. } => Meta::new(Write)
                .stage(Stage::Open)
                .history(Action::open())
                .agent(),
            Self::Import { .. } => Meta::new(Write).stage(Stage::Open).history(Action::open()),
            Self::New { .. } => Meta::new(Write).history(Action::open()).agent(),
            Self::Activate { .. } | Self::Close { .. } => Meta::new(Write),
            Self::Reload { id, .. } => Meta::new(Write)
                .stage(Stage::Open)
                .history(Action::document("reload", "读取磁盘版本", id))
                .agent(),
            Self::Save { id, .. } => Meta::new(Write)
                .stage(Stage::Save)
                .history(Action::document("save", "保存版本", id))
                .agent(),
            Self::Edit { id, edit, .. } => {
                let meta = Meta::new(AutoSave)
                    .stage(Stage::Edit)
                    .history(Action::edit(id, edit));
                if matches!(
                    edit,
                    Edit::PlaceBuiltin { .. } | Edit::AddCircuitLibrary { .. }
                ) {
                    meta
                } else {
                    meta.agent()
                }
            }
            Self::BuiltinCatalog { .. } | Self::BuiltinTemplate { .. } => {
                Meta::new(Read).stage(Stage::Library)
            }
            Self::MovePreview { .. } => Meta::new(Read),
            Self::Undo { id, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::document("undo", "撤销修改", id))
                .agent(),
            Self::Redo { id, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::document("redo", "重做修改", id))
                .agent(),
            Self::Observe { .. } | Self::ObserveXml { .. } | Self::ObserveEdits { .. } => {
                Meta::new(Read).stage(Stage::Observe).agent()
            }
            Self::Template { .. } | Self::Properties { .. } | Self::Catalog { .. } => {
                Meta::new(Read).stage(Stage::Library).agent()
            }
            Self::Render { .. } => Meta::new(Read).stage(Stage::Render).agent(),
            Self::Symbols { .. } => Meta::new(Read).stage(Stage::Render),
            Self::Connections { .. } => Meta::new(Read).stage(Stage::Observe),
            Self::Simulate { .. } | Self::Trace { .. } => {
                Meta::new(Read).stage(Stage::Verify).agent()
            }
            Self::LogicRead { .. } | Self::LogicCompare { .. } | Self::LogicPreview { .. } => {
                Meta::new(Read).stage(Stage::Verify).agent()
            }
            Self::LogicRender { .. } => Meta::new(Read).stage(Stage::Render),
            Self::LogicApply { id, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::document("logic", "生成组合逻辑", id))
                .agent(),
            Self::InterfaceRead { .. } | Self::InterfacePreview { .. } => Meta::new(Read).agent(),
            Self::InterfaceApply { id, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::document("interface", "修改封装与接口", id))
                .agent(),
            Self::InterfaceRender { .. } => Meta::new(Read).stage(Stage::Render),
            Self::WriteArtwork { .. } | Self::ProjectExport { .. } => {
                Meta::new(Read).stage(Stage::Export)
            }
            Self::ImportDisplayImage { .. }
            | Self::ReadDisplayImage { .. }
            | Self::ProjectInfo { .. }
            | Self::ProjectExportTarget { .. } => Meta::new(Read),
            Self::HistoryList { .. } => Meta::new(Read).agent(),
            Self::HistoryReview { .. } => Meta::new(Read),
            Self::HistoryPreview { .. } => Meta::new(Read).stage(Stage::Render),
            Self::HistoryRestore { id, entry, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::restore(id, entry)),
        }
    }
}

/// Fits the whole definition into a bounded image: the viewport covers the
/// observed bounds plus a margin, scaled to the pixel budget.
pub(crate) fn fitted_viewport(observation: &Value) -> Viewport {
    viewport_fit(observation).0
}

/// Keep the render limit for large sheets, but let reviewers require a
/// complete image. The selection bounds of a pin exclude its label.
pub(crate) fn viewport_fit(observation: &Value) -> (Viewport, bool) {
    // JSON numbers arrive as integers; a float would lose the grid.
    let number = |value: &Value| {
        value
            .as_i64()
            .or_else(|| value.as_f64().map(|n| n.round() as i64))
            .unwrap_or(0)
    };
    let bounds = &observation["focus"]["bounds"];
    let mut left = number(&bounds["x"]);
    let mut top = number(&bounds["y"]);
    let mut right = left + number(&bounds["width"]);
    let mut bottom = top + number(&bounds["height"]);
    for c in observation["focus"]["components"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let label = &c["labelBounds"];
        if label.is_object() {
            let x = number(&label["x"]);
            let y = number(&label["y"]);
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + number(&label["width"]));
            bottom = bottom.max(y + number(&label["height"]));
        }
    }
    let margin = 24;
    let full_width = right - left + margin * 2;
    let full_height = bottom - top + margin * 2;
    let width = full_width.clamp(160, 8000);
    let height = full_height.clamp(100, 8000);
    (
        Viewport {
            x: (left - margin) as i32,
            y: (top - margin) as i32,
            width: width as u32,
            height: height as u32,
            scale: (1400. / width as f64)
                .min(900. / height as f64)
                .clamp(0.05, 2.),
        },
        full_width <= width && full_height <= height,
    )
}

/// Which component records each key: the first of the circuit with exactly
/// that key, otherwise one made from the library tool.
fn symbol_sources(
    circuit: Option<&vibe_circuit_document::Circuit>,
    keys: Vec<SymbolKey>,
) -> Vec<SymbolSource> {
    use std::collections::HashMap;
    fn library(value: Option<&str>) -> Option<&str> {
        value.filter(|library| !library.is_empty())
    }
    // A kind: library (none for the file's circuits), name, attributes.
    type Kind<'a> = (Option<&'a str>, &'a str, &'a BTreeMap<String, String>);
    let mut placed: HashMap<Kind, &str> = HashMap::new();
    for c in circuit.map(|c| c.components.as_slice()).unwrap_or_default() {
        placed
            .entry((
                library(c.library.as_deref()),
                c.name.as_str(),
                &c.attributes,
            ))
            .or_insert(&c.id);
    }
    keys.into_iter()
        .map(|key| {
            match placed.get(&(
                library(key.library.as_deref()),
                key.name.as_str(),
                &key.attributes,
            )) {
                Some(&id) => SymbolSource::Placed { id: id.to_string() },
                None => SymbolSource::Made {
                    library: key.library.filter(|library| !library.is_empty()),
                    name: key.name,
                    attributes: key.attributes,
                },
            }
        })
        .collect()
}

/// Attribute name/value pairs of the first serialized `<comp>` in a native reply.
pub(crate) fn component_attributes(component: &Value) -> Option<BTreeMap<String, String>> {
    component["children"].as_array().map(|all| {
        all.iter()
            .filter_map(|n| {
                Some((
                    n["attributes"]["name"].as_str()?.to_string(),
                    n["attributes"]["val"]
                        .as_str()
                        .or_else(|| n["text"].as_str())
                        .unwrap_or("")
                        .to_string(),
                ))
            })
            .collect()
    })
}

/// The edit result: the view change plus the history title and the selection
/// the canvas restores. `noop` means nothing was written.
pub(crate) fn edit_result(outcome: &EditOutcome, change: DocumentChange, noop: bool) -> EditResult {
    EditResult {
        revision: change.revision.clone(),
        noop: noop || outcome.title.is_empty() && outcome.changed_circuits.is_empty(),
        title: outcome.title.clone(),
        circuit: outcome.circuit.clone(),
        changed_circuits: outcome.changed_circuits.clone(),
        selection: Selection {
            components: outcome.components.clone(),
            wires: outcome.wires.clone(),
        },
        unconnected: Vec::new(),
        change,
    }
}

fn undo_result(outcome: EditOutcome, change: DocumentChange, verb: &str) -> EditResult {
    let mut result = edit_result(&outcome, change, outcome.title.is_empty());
    result.title = if outcome.title.is_empty() {
        format!("{verb}修改")
    } else {
        format!("{verb}：{}", outcome.title)
    };
    result
}

/// The result as a value, its change (the bulk: the changed circuits)
/// converted by the document crate.
fn edit_value(mut result: EditResult) -> Result<Value> {
    let change = result.change.to_json().map_err(|e| e.to_string())?;
    result.change.circuits.clear();
    let mut value = value(result)?;
    value["change"] = change;
    Ok(value)
}

pub(crate) fn view_value(view: DocumentView) -> Result<Value> {
    Ok(view.to_json().map_err(|e| e.to_string())?)
}

pub(crate) fn serialized_component(reply: &Value) -> Result<&Value> {
    Ok(reply["children"]
        .as_array()
        .and_then(|all| all.iter().find(|n| n["tag"] == "comp"))
        .ok_or("元件序列化失败")?)
}

fn placed_values(template: &Value) -> Result<(String, BTreeMap<String, String>)> {
    let component = serialized_component(template)?;
    let name = component["attributes"]["name"]
        .as_str()
        .ok_or("元件名称缺失")?
        .to_owned();
    Ok((name, component_attributes(component).unwrap_or_default()))
}

/// Keep the keycap out of native factory validation. The runtime still
/// checks the actual Button and its output against the rest of the sheet.
fn take_button(
    source: &vibe_circuit_document::Revision,
    library: Option<&str>,
    name: &str,
    attributes: &mut BTreeMap<String, String>,
) -> Result<Option<String>> {
    let Some(raw) = attributes.remove(button::KEY) else {
        return Ok(None);
    };
    if name != "Button"
        || library.is_none()
        || library != source.builtin_id(BuiltinLibrary::Io)?.as_deref()
    {
        return Err("外设按钮需要 I/O 库的按钮元件".into());
    }
    if let Some(icon) = button::icon(&raw)? {
        crate::documents::images::check_path(&icon)?;
    }
    Ok(Some(raw))
}

/// Match both the library descriptor and its unique id. For a missing
/// library use the document's normal allocator on a private snapshot.
/// Its separate native cache slot leaves the open revision and run intact.
fn builtin_palette(
    doc: Document,
    circuit: &str,
    library: BuiltinLibrary,
) -> Result<(Document, String)> {
    if let Some(id) = doc.builtin_id(library)? {
        return Ok((doc, id));
    }
    let mut projected = doc.preview(&doc.revision(), circuit, Edit::AddLibrary { library })?;
    projected.id = format!("{}:palette:{}", doc.id, library.descriptor());
    let id = projected.builtin_id(library)?.ok_or("无法确定元件库。")?;
    Ok((projected, id))
}

impl Host {
    /// Adds the width conflicts of the circuits an edit, undo or redo changed,
    /// read from the native runtime at the new revision, so the canvas draws
    /// them with the change. They are left out when the runtime cannot read
    /// them; the canvas then asks with its next `symbols`.
    async fn add_width_errors(&self, result: &mut EditResult) {
        let change = &mut result.change;
        if result.noop || change.base == change.revision {
            return;
        }
        let _widths = timing::span("edit.widths");
        let names: Vec<String> = change.circuits.iter().map(|c| c.name.clone()).collect();
        if names.is_empty() {
            change.width_errors = Some(BTreeMap::new());
            return;
        }
        let Ok(revision) = self.revision_at(&change.id, &change.revision).await else {
            return;
        };
        let read = self
            .native
            .lock()
            .await
            .width_errors(&revision, &names)
            .await;
        change.width_errors = read.ok().map(|found| {
            names
                .into_iter()
                .zip(found)
                .filter_map(|(name, points)| Some((name, points?)))
                .collect()
        });
    }
    async fn builtin_catalog(
        &self,
        doc: Document,
        circuit: &str,
        library: BuiltinLibrary,
    ) -> Result<Value> {
        let (palette, id) = builtin_palette(doc, circuit, library)?;
        let revision = palette.snapshot();
        let palette = self.native.lock().await.catalog(&revision, circuit).await?;
        let group = palette["children"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|g| {
                g["attributes"]["id"] == id
                    && g["children"].as_array().is_some_and(|tools| {
                        tools.iter().any(|t| t["attributes"]["disabled"].is_null())
                    })
            });
        Ok(group
            .ok_or_else(|| format!("当前运行时无法提供 {} 元件库。", library.descriptor()))?
            .clone())
    }
    /// A place or attributes edit as the native runtime resolves it against
    /// the revision the caller saw: canonical name and attribute values,
    /// checked (placement conflicts, invalid values). A placement also
    /// returns the runtime's template, with its ports. Other edits pass.
    async fn resolve_edit(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        edit: Edit,
        placement_source: Option<&vibe_circuit_document::Revision>,
    ) -> Result<(Edit, Option<Value>)> {
        match edit {
            Edit::AddCircuitLibrary { path } => {
                let doc = self.checked_document(id, revision).await?;
                crate::documents::interfaces::source_ready(&doc)?;
                let source = doc
                    .path
                    .as_deref()
                    .ok_or("请先保存当前电路，再添加外部库")?;
                let base = source.parent().ok_or("无法确定电路目录")?;
                let file = PathBuf::from(path);
                let file = if file.is_absolute() {
                    file
                } else {
                    base.join(file)
                }
                .canonicalize()?;
                let meta = file.metadata()?;
                if !meta.is_file()
                    || meta.len() > 32 * 1024 * 1024
                    || !file
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("circ"))
                {
                    return Err("请选择不超过 32 MB 的 .circ 电路库".into());
                }
                if file == source
                    || doc.library_descriptors().iter().any(|desc| {
                        desc.strip_prefix("file#").is_some_and(|path| {
                            vibe_circuit_document::library_file_path(base, path)
                                .canonicalize()
                                .ok()
                                .as_ref()
                                == Some(&file)
                        })
                    })
                {
                    return Err("不能添加当前电路或已经存在的元件库".into());
                }
                let nested = vibe_logisim_runtime::library_dependencies(&file)?;
                if nested
                    .keys()
                    .any(|path| path.canonicalize().is_ok_and(|p| p == source || p == file))
                {
                    return Err("电路库不能循环引用".into());
                }
                let path = file
                    .strip_prefix(base)
                    .unwrap_or(&file)
                    .to_str()
                    .ok_or("无法读取库路径")?
                    .to_owned();
                let edit = Edit::AddCircuitLibrary { path: path.clone() };
                let mut preview = doc.preview(revision, circuit, edit.clone())?;
                preview.id = format!("{id}:palette:file");
                let added = preview
                    .view()?
                    .libraries
                    .into_iter()
                    .find(|lib| lib.descriptor == format!("file#{path}"))
                    .ok_or("无法确认元件库")?;
                let palette = self
                    .native
                    .lock()
                    .await
                    .catalog(&preview.snapshot(), circuit)
                    .await?;
                if !palette["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|group| {
                        group["attributes"]["id"] == added.id
                            && group["children"].as_array().is_some_and(|tools| {
                                tools
                                    .iter()
                                    .any(|tool| tool["attributes"]["disabled"].is_null())
                            })
                    })
                {
                    return Err("没有可放置的子电路，请检查电路库和依赖".into());
                }
                Ok((edit, None))
            }
            Edit::AddLibrary { library } => {
                let doc = self.checked_document(id, revision).await?;
                crate::documents::interfaces::source_ready(&doc)?;
                self.builtin_catalog(doc, circuit, library).await?;
                Ok((Edit::AddLibrary { library }, None))
            }
            Edit::Place {
                name,
                library,
                location,
                mut attributes,
            } => {
                // A display's native definition may not exist until this edit.
                // The document checks the complete pinout and creates both atomically.
                if display::is_placement(&name, library.as_deref(), &attributes) {
                    return Ok((
                        Edit::Place {
                            name,
                            library,
                            location,
                            attributes,
                        },
                        None,
                    ));
                }
                let current;
                let source = match placement_source {
                    Some(snapshot) => snapshot,
                    None => {
                        current = self.revision_at(id, revision).await?;
                        &current
                    }
                };
                // A batch can delete the final occurrence before placing a
                // second one. Only a complete definition can recreate its pins.
                if library.is_none()
                    && name.starts_with("VibeDisplay_")
                    && source
                        .circuit_view(&name)?
                        .is_some_and(|c| c.display_carrier == Some(true))
                {
                    return Err("请从显示器元件放置，或复制已有显示器".into());
                }
                let cap = take_button(source, library.as_deref(), &name, &mut attributes)?;
                let mouse = mouse::take(source, library.as_deref(), &name, &mut attributes)?;
                let extra = picture::take(source, library.as_deref(), &name, &mut attributes)?;
                let _template = timing::span("edit.template");
                let template = self
                    .native
                    .lock()
                    .await
                    .template(
                        source,
                        circuit,
                        library.clone(),
                        name,
                        Some(location),
                        attributes,
                    )
                    .await?;
                let (name, mut attributes) = placed_values(&template)?;
                if let Some((raw, _)) = mouse {
                    attributes.insert(mouse::KEY.into(), raw);
                }
                if let Some(raw) = cap {
                    attributes.insert(button::KEY.into(), raw);
                }
                if let Some(raw) = extra {
                    attributes.insert(picture::KEY.into(), raw);
                }
                Ok((
                    Edit::Place {
                        name,
                        library,
                        location,
                        attributes,
                    },
                    Some(template),
                ))
            }
            Edit::PlaceBuiltin {
                name,
                library,
                location,
                mut attributes,
            } => {
                let doc = self.checked_document(id, revision).await?;
                crate::documents::interfaces::source_ready(&doc)?;
                let (palette, lib) = builtin_palette(doc, circuit, library)?;
                let snapshot = palette.snapshot();
                let cap = take_button(&snapshot, Some(&lib), &name, &mut attributes)?;
                let extra = picture::take(&snapshot, Some(&lib), &name, &mut attributes)?;
                let _template = timing::span("edit.template");
                let template = self
                    .native
                    .lock()
                    .await
                    .template(
                        &snapshot,
                        circuit,
                        Some(lib),
                        name,
                        Some(location),
                        attributes,
                    )
                    .await?;
                let (name, mut attributes) = placed_values(&template)?;
                if let Some(raw) = cap {
                    attributes.insert(button::KEY.into(), raw);
                }
                if let Some(raw) = extra {
                    attributes.insert(picture::KEY.into(), raw);
                }
                Ok((
                    Edit::PlaceBuiltin {
                        name,
                        library,
                        location,
                        attributes,
                    },
                    Some(template),
                ))
            }
            Edit::Attributes {
                id: component_id,
                mut values,
            } => {
                if values.contains_key(button::KEY) {
                    let (revision, view) = self.revision_circuit(id, revision, circuit).await?;
                    let part = view
                        .and_then(|c| c.components.into_iter().find(|c| c.id == component_id))
                        .ok_or("按钮已不存在")?;
                    if !part.attributes.contains_key(button::KEY) || values.len() != 1 {
                        return Err("请单独修改已有的外设按钮".into());
                    }
                    let raw =
                        take_button(&revision, part.library.as_deref(), &part.name, &mut values)?
                            .ok_or("按钮缺少属性")?;
                    return Ok((
                        Edit::Attributes {
                            id: component_id,
                            values: BTreeMap::from([(button::KEY.into(), raw)]),
                        },
                        None,
                    ));
                }
                if display::definition(&values).is_some()
                    && self
                        .revision_at(id, revision)
                        .await?
                        .is_display(circuit, &component_id)?
                {
                    return Ok((
                        Edit::Attributes {
                            id: component_id,
                            values,
                        },
                        None,
                    ));
                }
                if values.contains_key(mouse::KEY) {
                    let (revision, view) = self.revision_circuit(id, revision, circuit).await?;
                    let part = view
                        .and_then(|c| c.components.into_iter().find(|c| c.id == component_id))
                        .ok_or("鼠标输入已不存在")?;
                    mouse::update(&revision, &part, &mut values)?;
                    return Ok((
                        Edit::Attributes {
                            id: component_id,
                            values,
                        },
                        None,
                    ));
                }
                let (revision, extra) = if let Some(raw) = values.remove(picture::KEY) {
                    let (revision, view) = self.revision_circuit(id, revision, circuit).await?;
                    let mut part = view
                        .and_then(|c| c.components.into_iter().find(|c| c.id == component_id))
                        .ok_or("图片显示器已不存在")?;
                    if !part.attributes.contains_key(picture::KEY)
                        || values.keys().any(|k| k != "matrixcols")
                    {
                        return Err("图片显示器的元件类型或端口已变化".into());
                    }
                    part.attributes.insert(picture::KEY.into(), raw);
                    let extra = picture::take(
                        &revision,
                        part.library.as_deref(),
                        &part.name,
                        &mut part.attributes,
                    )?
                    .ok_or("图片显示器缺少属性")?;
                    if values.is_empty() {
                        return Ok((
                            Edit::Attributes {
                                id: component_id,
                                values: BTreeMap::from([(picture::KEY.into(), extra)]),
                            },
                            None,
                        ));
                    }
                    (revision, Some(extra))
                } else {
                    (self.revision_at(id, revision).await?, None)
                };
                let _properties = timing::span("edit.properties");
                let checked = self
                    .native
                    .lock()
                    .await
                    .properties(&revision, circuit, &component_id, values, false)
                    .await?;
                let mut values =
                    component_attributes(serialized_component(&checked)?).ok_or("元件属性缺失")?;
                if let Some(raw) = extra {
                    values.insert(picture::KEY.into(), raw);
                }
                Ok((
                    Edit::Attributes {
                        id: component_id,
                        values,
                    },
                    None,
                ))
            }
            edit => Ok((edit, None)),
        }
    }
    /// A batch's edits resolved against one revision (one native load). The
    /// runtime checks each placement against the circuit as it is; the new
    /// parts are checked against each other here, as the runtime would once
    /// they are in: no exclusive port on another's, no two alike on one spot.
    pub(crate) async fn resolve_batch(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        edits: Vec<Edit>,
        placement_source: Option<&vibe_circuit_document::Revision>,
    ) -> Result<Vec<Edit>> {
        let mut resolved = Vec::with_capacity(edits.len());
        let mut placed: Vec<(String, Point, Vec<Point>)> = Vec::new();
        for (index, edit) in edits.into_iter().enumerate() {
            if !matches!(
                edit,
                Edit::Wire { .. }
                    | Edit::Place { .. }
                    | Edit::Delete { .. }
                    | Edit::Attributes { .. }
            ) {
                return Err("批量修改只能包含导线、放置、删除和属性修改，或者只包含移动".into());
            }
            let description = match &edit {
                Edit::Place { name, location, .. } => {
                    format!("{name}，锚点 ({}, {})", location.x, location.y)
                }
                Edit::Attributes { id, .. } => format!("元件 {id} 的属性"),
                _ => String::new(),
            };
            let (edit, template) = self
                .resolve_edit(id, revision, circuit, edit, placement_source)
                .await
                .map_err(|mut error| {
                    // Add context without replacing an existing timeout/exit code.
                    error.message =
                        format!("第 {} 项（{}）：{}", index + 1, description, error.message);
                    error
                })?;
            if let (Edit::Place { name, location, .. }, Some(template)) = (&edit, &template) {
                let exclusive: Vec<Point> = template["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|n| n["tag"] == "port" && n["attributes"]["exclusive"] == "true")
                    .filter_map(|n| {
                        let at = |key: &str| n["attributes"][key].as_str()?.parse::<i32>().ok();
                        Some(Point {
                            x: location.x + at("x")?,
                            y: location.y + at("y")?,
                        })
                    })
                    .collect();
                for (other, at, ports) in &placed {
                    if other == name && at == location {
                        return Err(format!(
                            "第 {} 项（{}）：此位置已有相同元件",
                            index + 1,
                            description
                        )
                        .into());
                    }
                    if exclusive.iter().any(|p| ports.contains(p)) {
                        return Err(format!(
                            "第 {} 项（{}）：此位置与同一批放置的元件冲突，请换一个位置",
                            index + 1,
                            description
                        )
                        .into());
                    }
                }
                placed.push((name.clone(), *location, exclusive));
            }
            resolved.push(edit);
        }
        Ok(resolved)
    }
    /// A copy of the document at the revision the caller saw.
    pub(crate) async fn checked_document(&self, id: &str, revision: &str) -> Result<Document> {
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id)?;
        doc.check(revision)?;
        Ok(doc.clone())
    }
    pub(crate) async fn document_request(&self, request: DocumentRequest) -> Result<Reply> {
        let value = match request {
            DocumentRequest::Status { summary } => {
                let w = self.workspace.lock().await;
                let documents = if summary == Some(true) {
                    value(
                        w.documents
                            .values()
                            .map(Document::summary)
                            .collect::<Vec<_>>(),
                    )?
                } else {
                    value(
                        w.documents
                            .values()
                            .map(Document::view)
                            .collect::<vibe_circuit_document::Result<Vec<_>>>()?,
                    )?
                };
                let active = w.active.clone();
                drop(w);
                Ok(
                    json!({"documents":documents,"autoSaveMode":self.auto_save_mode(),"active":active,"recoveryError":self.recovery_error,"folder":self.folder.lock().await.clone(),"runtime":self.native.lock().await.status()}),
                )
            }
            DocumentRequest::New { name } => {
                value(self.workspace.lock().await.insert(Document::new(name))?)
            }
            DocumentRequest::Open { path } => view_value(self.workspace.lock().await.open(&path)?),
            DocumentRequest::Import { name, xml } => {
                view_value(self.workspace.lock().await.insert(Document::from_bytes(
                    name,
                    None,
                    xml.into_bytes(),
                    false,
                )?)?)
            }
            DocumentRequest::Read { id, circuits } => {
                let workspace = self.workspace.lock().await;
                let document = workspace.get(&id)?;
                match circuits {
                    Some(circuits) => value(document.view_change(&document.revision(), &circuits)?),
                    None => value(document.view()?),
                }
            }
            DocumentRequest::Activate { id } => {
                let mut w = self.workspace.lock().await;
                w.get(&id)?;
                w.active = Some(id);
                Ok(Value::Null)
            }
            DocumentRequest::Source { id, revision } => {
                let workspace = self.workspace.lock().await;
                let document = workspace.get(&id)?;
                if let Some(revision) = revision {
                    document.check(&revision)?;
                }
                Ok(
                    json!({"xml":String::from_utf8_lossy(document.bytes()),"revision":document.revision()}),
                )
            }
            DocumentRequest::SourceStatus { id } => {
                // The entry look already read the file when it moved.
                let known = self.source_state(&id);
                match known {
                    Some(status) => value(status),
                    None => value(self.workspace.lock().await.get(&id)?.source_status()),
                }
            }
            DocumentRequest::Reload {
                id,
                revision,
                source_revision,
                discard,
            } => {
                let mut w = self.workspace.lock().await;
                let d = w.get_mut(&id)?;
                d.reload(&revision, &source_revision, discard)?;
                view_value(d.view()?)
            }
            DocumentRequest::Close {
                id,
                revision,
                discard,
            } => {
                let mut w = self.workspace.lock().await;
                w.get(&id)?.check(&revision)?;
                // Dispatch ends a run of the closed document after this request.
                w.close(&id, discard)?;
                Ok(json!({"closed":true}))
            }
            DocumentRequest::Save {
                id,
                revision,
                path,
                target_revision,
            } => {
                self.save_with_references(
                    &id,
                    &revision,
                    path.as_deref(),
                    target_revision.as_deref(),
                )
                .await
            }
            DocumentRequest::SaveTarget { path } => match std::fs::metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({"revision":null})),
                Err(e) => Err(e.into()),
                Ok(meta) if !meta.is_file() || meta.len() > 32 * 1024 * 1024 => {
                    Err("请选择不超过 32 MB 的电路文件".into())
                }
                Ok(_) => {
                    Ok(json!({"revision":vibe_circuit_document::digest(&std::fs::read(path)?)}))
                }
            },
            DocumentRequest::Edit {
                id,
                revision,
                circuit,
                edit,
            } => {
                let step = |e: &Edit| match e {
                    Edit::Move { ids, delta, detach } => Some(Move {
                        ids: ids.clone(),
                        delta: *delta,
                        connect: detach != &Some(true),
                    }),
                    _ => None,
                };
                let moves: Option<Vec<Move>> = match &edit {
                    Edit::Batch { edits } if !edits.is_empty() => edits.iter().map(step).collect(),
                    edit => step(edit).map(|m| vec![m]),
                };
                let edit = match edit {
                    _ if moves.is_some() => edit,
                    Edit::Batch { edits } => Edit::Batch {
                        edits: self
                            .resolve_batch(&id, &revision, &circuit, edits, None)
                            .await?,
                    },
                    edit => {
                        self.resolve_edit(&id, &revision, &circuit, edit, None)
                            .await?
                            .0
                    }
                };
                let mut result = if let Some(moves) = moves {
                    self.commit_moves(&id, &revision, &circuit, &moves).await?
                } else {
                    let mut w = self.workspace.lock().await;
                    let d = w.get_mut(&id)?;
                    let outcome = {
                        let _edit = timing::span("edit.apply");
                        d.edit(&revision, &circuit, edit)?
                    };
                    let change = {
                        let _view = timing::span("edit.view");
                        d.view_change(&revision, &outcome.changed_circuits)?
                    };
                    edit_result(&outcome, change, false)
                };
                self.add_width_errors(&mut result).await;
                let _value = timing::span("edit.value");
                edit_value(result)
            }
            DocumentRequest::MovePreview {
                id,
                revision,
                circuit,
                ids,
                delta,
            } => {
                let start = self.revision_at(&id, &revision).await?;
                let _preview = timing::span("move.preview");
                let gesture = self
                    .native
                    .lock()
                    .await
                    .moves(&start, &circuit, &ids, delta, true)
                    .await?;
                value(MovePreview {
                    removed: gesture.wires.removed,
                    added: gesture
                        .wires
                        .added
                        .into_iter()
                        .map(|(from, to)| Segment { from, to })
                        .collect(),
                    unconnected: gesture.unconnected,
                })
            }
            DocumentRequest::Undo { id, revision } => {
                let (outcome, change) = {
                    let mut w = self.workspace.lock().await;
                    let d = w.get_mut(&id)?;
                    let outcome = d.undo(&revision)?;
                    let change = d.view_change(&revision, &outcome.changed_circuits)?;
                    (outcome, change)
                };
                let mut result = undo_result(outcome, change, "撤销");
                self.add_width_errors(&mut result).await;
                edit_value(result)
            }
            DocumentRequest::Redo { id, revision } => {
                let (outcome, change) = {
                    let mut w = self.workspace.lock().await;
                    let d = w.get_mut(&id)?;
                    let outcome = d.redo(&revision)?;
                    let change = d.view_change(&revision, &outcome.changed_circuits)?;
                    (outcome, change)
                };
                let mut result = undo_result(outcome, change, "重做");
                self.add_width_errors(&mut result).await;
                edit_value(result)
            }
            DocumentRequest::Observe {
                id,
                revision,
                circuit,
            } => {
                let revision = self.revision_at(&id, &revision).await?;
                let _observe = timing::span("observe");
                let text = self
                    .native
                    .lock()
                    .await
                    .observe_raw(&revision, &circuit)
                    .await?;
                return Ok(Reply::Text(text));
            }
            DocumentRequest::ObserveXml {
                id,
                revision,
                circuit,
                xml,
            } => {
                // The proposal goes to the runtime as the document's next
                // revision, so applying the same XML afterwards sends nothing.
                let proposed = {
                    let w = self.workspace.lock().await;
                    w.get(&id)?
                        .preview(&revision, &circuit, Edit::Replace { xml, title: None })?
                        .snapshot()
                };
                let _observe = timing::span("observe");
                let text = self
                    .native
                    .lock()
                    .await
                    .observe_raw(&proposed, &circuit)
                    .await?;
                return Ok(Reply::Text(text));
            }
            DocumentRequest::ObserveEdits {
                id,
                revision,
                circuit,
                edits,
            } => {
                let edits = self
                    .resolve_batch(&id, &revision, &circuit, edits, None)
                    .await?;
                let proposed = {
                    let w = self.workspace.lock().await;
                    w.get(&id)?
                        .preview(&revision, &circuit, Edit::Batch { edits })?
                        .snapshot()
                };
                let text = self
                    .native
                    .lock()
                    .await
                    .observe_raw(&proposed, &circuit)
                    .await?;
                return Ok(Reply::Text(text));
            }
            DocumentRequest::Symbols {
                id,
                revision,
                circuit,
                symbols,
            } => {
                let (revision, view) = self.revision_circuit(&id, &revision, &circuit).await?;
                let sources = symbol_sources(view.as_ref(), symbols);
                let _symbols = timing::span("symbols");
                let text = self
                    .native
                    .lock()
                    .await
                    .symbols(&revision, &circuit, &sources)
                    .await?;
                return Ok(Reply::Text(text));
            }
            DocumentRequest::Connections {
                id,
                revision,
                circuit,
                components,
                wires,
                point,
            } => {
                let revision = self.revision_at(&id, &revision).await?;
                let seeds = ConnectionSeeds {
                    components,
                    wires,
                    point: point.map(|p| (Point { x: p.x, y: p.y }, p.radius)),
                };
                let _connections = timing::span("connections");
                let text = self
                    .native
                    .lock()
                    .await
                    .connections(&revision, &circuit, &seeds)
                    .await?;
                return Ok(Reply::Text(text));
            }
            DocumentRequest::BuiltinCatalog {
                id,
                revision,
                circuit,
                library,
            } => {
                let doc = self.checked_document(&id, &revision).await?;
                self.builtin_catalog(doc, &circuit, library).await
            }
            DocumentRequest::BuiltinTemplate {
                id,
                revision,
                circuit,
                library,
                name,
                mut attributes,
            } => {
                let doc = self.checked_document(&id, &revision).await?;
                let (palette, lib) = builtin_palette(doc, &circuit, library)?;
                let snapshot = palette.snapshot();
                take_button(&snapshot, Some(&lib), &name, &mut attributes)?;
                let mut native = self.native.lock().await;
                let template = native
                    .template(
                        &snapshot,
                        &circuit,
                        Some(lib.clone()),
                        name,
                        None,
                        attributes,
                    )
                    .await?;
                let (name, attributes) = placed_values(&template)?;
                let symbol = SymbolSource::Made {
                    library: Some(lib),
                    name,
                    attributes,
                };
                let response = native.symbols(&snapshot, &circuit, &[symbol]).await?;
                let mut drawings: Value =
                    serde_json::from_str(response.get()).map_err(|e| e.to_string())?;
                let picture = drawings["symbols"][0].take();
                if !picture["ops"].is_array() {
                    return Err(picture["error"]
                        .as_str()
                        .unwrap_or("无法绘制元件预览")
                        .to_string()
                        .into());
                }
                Ok(
                    json!({"template":template,"picture":picture,"paletteIdentity":palette.palette_identity()}),
                )
            }
            DocumentRequest::Template {
                id,
                revision,
                circuit,
                library,
                name,
                attributes,
            } => {
                let revision = self.revision_at(&id, &revision).await?;
                let mut attributes = attributes.unwrap_or_default();
                take_button(&revision, library.as_deref(), &name, &mut attributes)?;
                Ok(self
                    .native
                    .lock()
                    .await
                    .template(&revision, &circuit, library, name, None, attributes)
                    .await?)
            }
            DocumentRequest::Properties {
                id,
                revision,
                circuit,
                component,
            } => {
                let revision = self.revision_at(&id, &revision).await?;
                Ok(self
                    .native
                    .lock()
                    .await
                    .properties(&revision, &circuit, &component, BTreeMap::new(), true)
                    .await?)
            }
            DocumentRequest::Catalog {
                id,
                revision,
                circuit,
            } => {
                let revision = self.revision_at(&id, &revision).await?;
                Ok(self
                    .native
                    .lock()
                    .await
                    .catalog(&revision, &circuit)
                    .await?)
            }
            DocumentRequest::Render {
                id,
                pin_names,
                revision,
                circuit,
                x,
                y,
                width,
                height,
                scale,
            } => {
                let revision = if let Some(names) = pin_names {
                    let doc = self.checked_document(&id, &revision).await?;
                    pin_names::named(&doc, &circuit, &names)?.snapshot()
                } else {
                    self.revision_at(&id, &revision).await?
                };
                let mut native = self.native.lock().await;
                let viewport = match (x, y, width, height, scale) {
                    (Some(x), Some(y), Some(width), Some(height), Some(scale)) => Viewport {
                        x,
                        y,
                        width,
                        height,
                        scale,
                    },
                    _ => fitted_viewport(&native.observe(&revision, &circuit).await?),
                };
                let _render = timing::span("render");
                let image = native.render(&revision, &circuit, viewport).await?;
                Ok(json!({
                    "image": image,
                    "viewport": {
                        "x": viewport.x,
                        "y": viewport.y,
                        "width": viewport.width,
                        "height": viewport.height,
                        "scale": viewport.scale,
                    },
                }))
            }
            DocumentRequest::Simulate {
                id,
                pin_names,
                revision,
                circuit,
                vectors,
                engine,
            } => {
                let doc = self.checked_document(&id, &revision).await?;
                let named = pin_names::named(&doc, &circuit, &pin_names.unwrap_or_default())?;
                let mut result = self
                    .verify_batch(&named, &circuit, vectors, &[], engine)
                    .await?;
                result["revision"] = json!(revision);
                Ok(result)
            }
            DocumentRequest::Trace {
                id,
                pin_names,
                revision,
                circuit,
                ticks,
                inputs,
                events,
                buttons,
                reset,
                program,
                watches,
                engine,
            } => {
                let doc = self.checked_document(&id, &revision).await?;
                let named = pin_names::named(&doc, &circuit, &pin_names.unwrap_or_default())?;
                let mut result = self
                    .trace_document(
                        &named,
                        &circuit,
                        TracePlan {
                            engine,
                            ticks,
                            inputs,
                            watches,
                            events,
                            buttons,
                            reset,
                            program: program.map(|p| (p.component, p.words)),
                        },
                    )
                    .await?;
                result["revision"] = json!(revision);
                Ok(result)
            }
            DocumentRequest::LogicRead {
                id,
                pin_names,
                revision,
                circuit,
            } => value(
                self.read_logic(&id, &revision, &circuit, pin_names.unwrap_or_default())
                    .await?,
            ),
            DocumentRequest::LogicCompare {
                id,
                pin_names,
                revision,
                circuit,
                draft,
            } => value(
                self.compare_logic(
                    &id,
                    &revision,
                    &circuit,
                    draft,
                    pin_names.unwrap_or_default(),
                )
                .await?,
            ),
            DocumentRequest::LogicPreview {
                id,
                new_circuit,
                pin_names,
                revision,
                circuit,
                draft,
            } => value(
                self.preview_logic(
                    &id,
                    &revision,
                    &circuit,
                    new_circuit,
                    draft,
                    pin_names.unwrap_or_default(),
                )
                .await?,
            ),
            DocumentRequest::LogicRender {
                id,
                revision,
                circuit,
                preview_id,
                row,
                before,
            } => value(
                self.render_logic(&id, &revision, &circuit, &preview_id, row, before)
                    .await?,
            ),
            DocumentRequest::LogicApply {
                id,
                revision,
                circuit,
                preview_id,
            } => {
                let mut result = self
                    .apply_logic(&id, &revision, &circuit, &preview_id)
                    .await?;
                self.add_width_errors(&mut result).await;
                edit_value(result)
            }
            DocumentRequest::InterfaceRead {
                id,
                revision,
                circuit,
            } => self.read_interface(&id, &revision, &circuit).await,
            DocumentRequest::InterfacePreview {
                id,
                revision,
                circuit,
                draft,
            } => {
                self.preview_interface(&id, &revision, &circuit, &draft)
                    .await
            }
            DocumentRequest::InterfaceApply {
                id,
                revision,
                circuit,
                preview_id,
                draft,
            } => {
                self.apply_interface(&id, &revision, &circuit, &preview_id, &draft)
                    .await
            }
            DocumentRequest::InterfaceRender {
                id,
                revision,
                preview_id,
                circuit,
            } => {
                self.render_interface(&id, &revision, &preview_id, &circuit)
                    .await
            }
            DocumentRequest::ProjectInfo { id, revision } => {
                self.project_info(&id, &revision).await
            }
            DocumentRequest::ImportDisplayImage { id, revision, data } => {
                self.import_display_image(&id, &revision, &data).await
            }
            DocumentRequest::ReadDisplayImage { id, revision, path } => {
                self.read_display_image(&id, &revision, &path).await
            }
            DocumentRequest::WriteArtwork {
                id,
                revision,
                stamp,
                expected,
                artwork,
            } => {
                self.write_artwork(&id, &revision, &stamp, expected.as_deref(), &artwork)
                    .await
            }
            DocumentRequest::ProjectExport {
                id,
                revision,
                path,
                expected_revision,
                panel,
                artwork,
                native_display,
            } => {
                self.project_export(
                    &id,
                    &revision,
                    path.as_deref(),
                    expected_revision.as_deref(),
                    project_info::Extras {
                        panel: panel.as_deref(),
                        artwork: artwork.as_deref(),
                        native_display: native_display.unwrap_or(false),
                    },
                )
                .await
            }
            DocumentRequest::ProjectExportTarget { path } => project_info::export_target(&path),
            DocumentRequest::HistoryList { id } => self.history_list(&id).await,
            DocumentRequest::HistoryReview {
                id,
                revision,
                entry,
                mode,
            } => self.history_review(&id, &revision, &entry, &mode).await,
            DocumentRequest::HistoryPreview {
                id,
                revision,
                entry,
                mode,
                circuit,
                candidate,
            } => {
                self.history_preview(&id, &revision, &entry, &mode, &circuit, candidate)
                    .await
            }
            DocumentRequest::HistoryRestore {
                id,
                revision,
                entry,
            } => self.history_restore(&id, &revision, &entry).await,
        };
        value.map(Reply::Value)
    }
}
