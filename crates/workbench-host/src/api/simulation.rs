use super::{Effect::*, Meta};
use crate::{
    Host, Result,
    app::diagnostics::Stage,
    documents::{history::Action, verification::CheckEngine},
    value,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use vibe_circuit_document::Edit;
use vibe_logisim_runtime::simulation::{
    Command, IndependentInputs, MemoryPage, MemoryStorage, RefreshInputs, RunDocument, RunInfo,
};

/// The interactive run and the frames kept from it.
///
/// There is at most one run. The window drives it with `simulationStart`, `simulationRefresh`,
/// `simulationCommand`, `simulationNavigate`, `simulationMirror` and `simulationStop`, all
/// addressed to a specific `runId` (or the current run when omitted).
/// Follow the run through `simulation` events:
/// every subscription starts with the run's whole state (`run`, then a full
/// `frame`), then gets each frame with what changed, then `ended`. Replies
/// never carry run state. None of these requests changes a document:
/// stimulus never makes a revision and never saves. Only `memoryWrite`,
/// which edits a ROM's stored contents, does.
///
/// Optional `engine` on start or refresh chooses `auto` or `compatibility`.
/// Omission prefers the original runtime when installed. In automatic mode `RunInfo.engine`
/// identifies the active propagator. A further `run` event with the same id
/// reports a switch to compatibility. Keep the frame until the new one arrives.
/// The same command numbers continue across the switch.
///
/// The agent reads frames the user kept (`observationList`, `observationGet`,
/// `observationImage`); it never drives the run. Its vector and trace tools
/// are the `simulate` and `trace` review requests, which run in a separate
/// process and never touch the run.
#[derive(Debug, Deserialize, Serialize, ts_rs::TS)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SimulationRequest {
    /// Opaque file and transitive library stamps for local panel recovery.
    PeripheralSource {
        id: String,
        revision: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        summary_only: Option<bool>,
    },
    /// Let an idle host prepare or discard an empty process while the
    /// simulation menu is open. Does not start a run or load the document.
    SimulationPrepare {
        document_id: String,
        revision: String,
        circuit: String,
        active: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        engine: Option<CheckEngine>,
    },
    /// Ends the current run and starts one of `circuit` at `revision`, its
    /// clock at `frequency` (2 Hz otherwise). Returns the `RunInfo` once the
    /// run showed its first frame. Pass replaceRunId to restart only that
    /// exact run on the same document revision, after preparing a first frame.
    SimulationStart {
        document_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        replace_run_id: Option<String>,
        revision: String,
        circuit: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        engine: Option<CheckEngine>,
        #[serde(default)]
        #[ts(optional)]
        frequency: Option<f64>,
    },
    /// Rebuild only after the previous run ended on an edit and no other
    /// run took over. Restore stable root pins before propagation. Resume
    /// continuous playback only when it was active and propagation is automatic.
    /// Include only independent roots already running and still visible.
    /// Their pin ids are local to each circuit. Omit hidden and refused views.
    SimulationRefresh {
        document_id: String,
        revision: String,
        circuit: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        engine: Option<CheckEngine>,
        previous_run_id: String,
        frequency: f64,
        automatic: bool,
        pins: BTreeMap<String, String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        independent: Option<Vec<IndependentInputs>>,
    },
    /// Replay one binary assignment. If idle, start this root with the chosen engine.
    /// An existing run retains its engine and must already belong to this root.
    /// Returns the run ID, start time and command sequence of the assignment.
    SimulationInputs {
        document_id: String,
        revision: String,
        circuit: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        engine: Option<CheckEngine>,
        pins: BTreeMap<String, bool>,
        #[serde(default)]
        #[ts(optional)]
        frequency: Option<f64>,
    },
    /// Sends a command to the run. Returns `{commandSequence}`: a frame with
    /// at least that sequence shows its effect.
    SimulationCommand {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        run_id: Option<String>,
        command: Command,
    },
    /// Shows a subcircuit instance of the run, keeping its state: the path
    /// holds component ids from the root circuit, and an empty path returns
    /// to the root. Releases held buttons and closes the memory page. When
    /// shifting pane focus, keepTrace preserves the original instance's
    /// waveform. Ordinary navigation clears it. Returns `{commandSequence}`.
    SimulationNavigate {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        keep_trace: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        run_id: Option<String>,
        // Omit to use the run's original root. Other roots share its clock.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        root_circuit: Option<String>,
        instance_path: Vec<String>,
    },
    /// Read a second instance in the same frame as the interactive view.
    /// [] selects the root. null stops mirroring. Returns {commandSequence}.
    SimulationMirror {
        run_id: String,
        // Omit to use the run's original root. Other roots share its clock.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        root_circuit: Option<String>,
        instance_path: Option<Vec<String>>,
    },
    /// Ends the run. Returns `{"stopped": false}` when no run matched.
    SimulationStop {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        run_id: Option<String>,
    },
    /// A page of a ROM's stored contents (`MemoryPage` with `design`
    /// storage), read through the editor worker. A RAM's contents belong to a
    /// run: send the run a `memory` command and read the page from its frames.
    Memory {
        id: String,
        revision: String,
        circuit: String,
        component: String,
        offset: u32,
        count: u32,
    },
    /// Writes one ROM word if it still holds `expected` (both hex). It is a
    /// document edit, saved like any other, so it ends a run of the old
    /// revision. Returns the document view.
    MemoryWrite {
        id: String,
        revision: String,
        circuit: String,
        component: String,
        address: u32,
        expected: String,
        value: String,
    },
    /// The frames kept for a document, newest first, as `ObservationSummary`
    /// rows. A file that cannot be read is a row with `damaged` set, which can
    /// only be deleted.
    ObservationList {
        id: String,
    },
    /// One kept frame of the document (`ObservationRecord`): its revision,
    /// root circuit, instance path, watched signals, waveform and component
    /// states, paged by `componentIds`, `offset` and `limit` (at most 4096).
    ObservationGet {
        id: String,
        record: String,
        #[serde(default)]
        #[ts(optional)]
        component_ids: Option<Vec<String>>,
        #[serde(default)]
        #[ts(optional)]
        offset: Option<usize>,
        #[serde(default)]
        #[ts(optional)]
        limit: Option<usize>,
    },
    /// The picture of a kept frame, as a PNG data URL. Fails for a record
    /// kept without one.
    ObservationImage {
        record: String,
    },
    /// Freezes a frame for the window to draw. Returns a one-use token
    /// and the whole picture from the same instant as the readings.
    ObservationPrepare {
        run: RunInfo,
        circuit: String,
        // Omit to use the run's original root. Other roots share its clock.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        root_circuit: Option<String>,
        instance_path: Vec<String>,
    },
    /// Keeps the prepared readings or, without a token, the newest frame
    /// already delivered. An optional PNG data URL is limited to 8 MB.
    ObservationCapture {
        #[serde(default)]
        #[ts(optional)]
        token: Option<String>,
        #[serde(default)]
        title: String,
        #[serde(default)]
        #[ts(optional)]
        image_data: Option<String>,
    },
    ObservationRename {
        record: String,
        title: String,
    },
    ObservationDelete {
        record: String,
    },
}

/// Components one kept frame returns at most unless the caller asks for fewer.
const PAGE: usize = 4096;

fn page_frame(
    frame: &mut vibe_logisim_runtime::simulation::Frame,
    component_ids: Option<Vec<String>>,
    offset: Option<usize>,
    limit: Option<usize>,
) {
    frame.page(
        component_ids.as_deref(),
        offset.unwrap_or(0),
        limit.unwrap_or(PAGE).min(PAGE),
    );
}

impl SimulationRequest {
    pub(crate) const OPS: &[&str] = &[
        "peripheralSource",
        "simulationPrepare",
        "simulationStart",
        "simulationRefresh",
        "simulationInputs",
        "simulationCommand",
        "simulationNavigate",
        "simulationMirror",
        "simulationStop",
        "memory",
        "memoryWrite",
        "observationList",
        "observationGet",
        "observationImage",
        "observationPrepare",
        "observationCapture",
        "observationRename",
        "observationDelete",
    ];
    pub(crate) fn meta(&self) -> Meta {
        match self {
            Self::PeripheralSource { .. }
            | Self::SimulationStart { .. }
            | Self::SimulationRefresh { .. }
            | Self::SimulationInputs { .. }
            | Self::SimulationCommand { .. }
            | Self::SimulationNavigate { .. }
            | Self::SimulationMirror { .. } => Meta::new(Read).stage(Stage::Simulation),
            Self::SimulationPrepare { .. } | Self::SimulationStop { .. } => Meta::new(Read),
            Self::ObservationList { .. }
            | Self::ObservationGet { .. }
            | Self::ObservationImage { .. } => Meta::new(Read).agent(),
            Self::ObservationPrepare { .. }
            | Self::ObservationCapture { .. }
            | Self::ObservationRename { .. }
            | Self::ObservationDelete { .. } => Meta::new(Read),
            Self::Memory { .. } => Meta::new(Read).stage(Stage::Library),
            Self::MemoryWrite { id, .. } => Meta::new(AutoSave)
                .stage(Stage::Edit)
                .history(Action::document("memory", "修改存储器内容", id)),
        }
    }
}

impl Host {
    fn interactive(
        &self,
        engine: Option<CheckEngine>,
    ) -> vibe_logisim_runtime::simulation::SimulationRegistry {
        match engine {
            Some(CheckEngine::Auto) => self.simulation.automatic(self.native.clone()),
            Some(CheckEngine::Compatibility) => self.simulation.compatibility(),
            None => self.simulation.clone(),
        }
    }

    pub(crate) async fn simulation_request(&self, request: SimulationRequest) -> Result<Value> {
        match request {
            SimulationRequest::PeripheralSource {
                id,
                revision,
                summary_only,
            } => {
                let doc = self.checked_document(&id, &revision).await?;
                tokio::task::spawn_blocking(move || {
                    peripheral_source(doc, summary_only.unwrap_or(false))
                })
                .await
                .map_err(|e| e.to_string())?
            }
            SimulationRequest::SimulationPrepare {
                document_id,
                revision,
                circuit,
                active,
                engine,
            } => {
                self.interactive(engine)
                    .prepare_start(&document_id, &revision, &circuit, active);
                Ok(Value::Null)
            }
            SimulationRequest::SimulationStart {
                document_id,
                replace_run_id,
                revision,
                circuit,
                engine,
                frequency,
            } => {
                let _starting = self.simulation_start.lock().await;
                let (revision, view) = self.revision_view(&document_id, &revision).await?;
                let document = RunDocument { revision, view };
                value(
                    self.interactive(engine)
                        .start_replacing(document, &circuit, frequency, replace_run_id.as_deref())
                        .await?,
                )
            }
            SimulationRequest::SimulationRefresh {
                document_id,
                revision,
                circuit,
                engine,
                previous_run_id,
                frequency,
                automatic,
                pins,
                independent,
            } => {
                let _starting = self.simulation_start.lock().await;
                let (revision, view) = self.revision_view(&document_id, &revision).await?;
                let document = RunDocument { revision, view };
                value(
                    self.interactive(engine)
                        .refresh(
                            document,
                            &circuit,
                            &previous_run_id,
                            frequency,
                            automatic,
                            RefreshInputs {
                                primary: &pins,
                                independent: independent.as_deref().unwrap_or_default(),
                            },
                        )
                        .await?,
                )
            }
            SimulationRequest::SimulationInputs {
                document_id,
                revision,
                circuit,
                engine,
                pins,
                frequency,
            } => {
                let _starting = self.simulation_start.lock().await;
                let (revision, view) = self.revision_view(&document_id, &revision).await?;
                let (run, sequence) = self
                    .interactive(engine)
                    .set_inputs_with_run(RunDocument { revision, view }, &circuit, &pins, frequency)
                    .await?;
                value(
                    json!({"startedAt":run.started_at,"runId":run.run_id,"commandSequence":sequence}),
                )
            }
            SimulationRequest::SimulationCommand { run_id, command } => {
                let sequence = self
                    .simulation
                    .command_for(run_id.as_deref(), command)
                    .await?;
                value(json!({"commandSequence": sequence}))
            }
            SimulationRequest::SimulationNavigate {
                keep_trace,
                run_id,
                root_circuit,
                instance_path,
            } => {
                let sequence = self
                    .simulation
                    .navigate_pane_for(
                        run_id.as_deref(),
                        root_circuit.as_deref(),
                        instance_path,
                        keep_trace.unwrap_or(false),
                    )
                    .await?;
                value(json!({"commandSequence": sequence}))
            }
            SimulationRequest::SimulationMirror {
                run_id,
                root_circuit,
                instance_path,
            } => {
                let sequence = self
                    .simulation
                    .mirror_for(&run_id, root_circuit.as_deref(), instance_path)
                    .await?;
                value(json!({"commandSequence": sequence}))
            }
            SimulationRequest::SimulationStop { run_id } => {
                value(json!({"stopped": self.simulation.stop_for(run_id.as_deref())}))
            }
            SimulationRequest::Memory {
                id,
                revision,
                circuit,
                component,
                offset,
                count,
            } => {
                self.rom_memory(id, revision, circuit, component, offset, count)
                    .await
            }
            SimulationRequest::MemoryWrite {
                id,
                revision,
                circuit,
                component,
                address,
                expected,
                value: word,
            } => {
                self.rom_write(id, revision, circuit, component, address, &expected, &word)
                    .await
            }
            SimulationRequest::ObservationList { id } => self.observations(&id).await,
            SimulationRequest::ObservationGet {
                id,
                record,
                component_ids,
                offset,
                limit,
            } => {
                let mut record = self.observation_record(&record).await?;
                if record.document_id != id {
                    return Err("这条观察不属于当前文档".into());
                }
                page_frame(&mut record.frame, component_ids, offset, limit);
                value(record)
            }
            SimulationRequest::ObservationImage { record } => self.observation_image(&record),
            SimulationRequest::ObservationPrepare {
                run,
                circuit,
                root_circuit,
                instance_path,
            } => {
                let token = uuid::Uuid::new_v4().to_string();
                let paint = self
                    .simulation
                    .prepare_picture(
                        &run,
                        root_circuit.as_deref().unwrap_or(&run.root_circuit),
                        &circuit,
                        &instance_path,
                        token.clone(),
                    )
                    .ok_or("仿真实例已切换，请重新留存。")?;
                Ok(json!({"token":token,"paint":paint}))
            }
            SimulationRequest::ObservationCapture {
                title,
                image_data,
                token,
            } => self.capture(title, image_data, token).await,
            SimulationRequest::ObservationRename { record, title } => {
                self.rename_observation(&record, &title)
            }
            SimulationRequest::ObservationDelete { record } => self.delete_observation(&record),
        }
    }
    async fn rom_memory(
        &self,
        id: String,
        revision: String,
        circuit: String,
        component: String,
        offset: u32,
        count: u32,
    ) -> Result<Value> {
        let (snapshot, view) = self.revision_circuit(&id, &revision, &circuit).await?;
        view.as_ref()
            .and_then(|c| {
                c.components
                    .iter()
                    .find(|c| c.id == component && c.name == "ROM")
            })
            .ok_or("请选择 ROM；RAM 内容需要在运行实例中读取")?;
        let page = self
            .native
            .lock()
            .await
            .memory(
                &snapshot,
                &circuit,
                &component,
                BTreeMap::from([
                    ("offset".into(), offset.to_string()),
                    ("count".into(), count.to_string()),
                ]),
                false,
            )
            .await?;
        value(design_page(&page))
    }
    #[allow(clippy::too_many_arguments)]
    async fn rom_write(
        &self,
        id: String,
        revision: String,
        circuit: String,
        component: String,
        address: u32,
        expected: &str,
        word: &str,
    ) -> Result<Value> {
        let (snapshot, view) = self.revision_circuit(&id, &revision, &circuit).await?;
        view.as_ref()
            .and_then(|c| {
                c.components
                    .iter()
                    .find(|c| c.id == component && c.name == "ROM")
            })
            .ok_or("请选择 ROM；RAM 修改属于运行实例")?;
        let result = self
            .native
            .lock()
            .await
            .memory(
                &snapshot,
                &circuit,
                &component,
                BTreeMap::from([
                    ("address".into(), address.to_string()),
                    ("expected".into(), expected.into()),
                    ("value".into(), word.into()),
                ]),
                true,
            )
            .await?;
        let contents = result["contents"].as_str().ok_or("无法序列化 ROM")?.into();
        let mut workspace = self.workspace.lock().await;
        let document = workspace.get_mut(&id)?;
        document.edit(
            &revision,
            &circuit,
            Edit::Attributes {
                id: component,
                values: BTreeMap::from([("contents".into(), contents)]),
            },
        )?;
        crate::api::document::view_value(document.view()?)
    }
}

/// The worker's page of a ROM as the typed page the run's RAM uses. The
/// worker answers with its reply element holding one `<memory>` page.
fn design_page(reply: &Value) -> MemoryPage {
    let page = if reply["tag"] == "memory" {
        reply
    } else {
        reply["children"]
            .as_array()
            .and_then(|children| children.iter().find(|child| child["tag"] == "memory"))
            .unwrap_or(reply)
    };
    let words = page["children"]
        .as_array()
        .map(|children| {
            children
                .iter()
                .filter(|word| word["tag"] == "word")
                .filter_map(|word| word["attributes"]["value"].as_str()?.parse().ok())
                .collect()
        })
        .unwrap_or_default();
    let number = |name: &str| {
        page["attributes"][name]
            .as_str()
            .and_then(|text| text.parse().ok())
            .unwrap_or_default()
    };
    MemoryPage {
        component_id: page["attributes"]["componentId"]
            .as_str()
            .unwrap_or_default()
            .into(),
        offset: number("offset"),
        address_bits: number("addressBits"),
        data_bits: number("dataBits"),
        length: number("length"),
        storage: MemoryStorage::Design,
        words,
    }
}

// A descriptor may suggest controls but cannot grant permission or run scripts.
// Only read a regular, bounded sidecar beside the actual open circuit.
fn peripheral_source(doc: vibe_circuit_document::Document, summary_only: bool) -> Result<Value> {
    use vibe_circuit_document::{FileStamp, digest};
    crate::documents::interfaces::source_ready(&doc)?;
    let libraries = vibe_logisim_runtime::LibrarySnapshot::read(&doc.snapshot())?;
    if !libraries.complete() {
        return Err("外设依赖不完整，请检查元件库".into());
    }
    let mut stamp = None;
    let mut profile = None;
    let mut artwork = None;
    let mut artwork_error = None;
    if let Some(path) = &doc.path {
        let current = FileStamp::at(path)?;
        if !doc.dirty() {
            stamp = Some(digest(format!("{current:?}").as_bytes()));
        }
        if !summary_only {
            match crate::documents::artwork::read(path) {
                Ok(data) => artwork = data,
                Err(e) => artwork_error = Some(e.to_string()),
            }
        }
        let mut name = path.as_os_str().to_owned();
        name.push(".panel.json");
        let sidecar = std::path::Path::new(&name);
        if let Ok(meta) = sidecar.symlink_metadata() {
            if !meta.is_file() || meta.len() > 1024 * 1024 {
                return Err("外设描述须为不超过 1 MB 的普通 JSON 文件".into());
            }
            profile = Some(std::fs::read_to_string(sidecar)?);
        }
    }
    Ok(json!({
        "stamp": stamp,
        "libraries": digest(format!("{libraries:?}").as_bytes()),
        "artworkKey":artwork.as_ref().map(|s|digest(s.as_bytes())),
        "artwork":artwork,
        "artworkError":artwork_error,
        "profileKey": profile.as_ref().map(|s| digest(s.as_bytes())),
        "profile": if summary_only {None} else {profile},
    }))
}
