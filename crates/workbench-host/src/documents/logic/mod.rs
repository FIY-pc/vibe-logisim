//! Combinational synthesis onto the current revision, through ordinary edits.
//! A preview freezes just the checked byte patch, never a second document.
mod binding;
mod check;
mod compare;
mod feedback;
pub use compare::LogicComparison;
mod layout;
mod linked;
mod parents;
pub(crate) mod pin_names;
mod spec;
mod trial;
pub(crate) use trial::detailed;

pub use binding::LogicRead;
pub use spec::LogicDraft;

use crate::{
    ErrorCode, Host, HostError, Result,
    api::document::{edit_result, viewport_fit},
    documents::interfaces::source_ready,
};
use binding::Board;
use serde::Serialize;
use std::{
    collections::{BTreeMap, VecDeque},
    path::PathBuf,
    sync::Arc,
};
use vibe_circuit_document::{Document, Edit, PreparedEdit};
use vibe_logisim_runtime::{Viewport, revision_dependencies};

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct LogicPreview {
    preview_id: String,
    auto_save: bool,
    functions: Vec<spec::LogicFunction>,
    shared_outputs: Vec<String>,
    gates: usize,
    tunnels: usize,
    components: usize,
    wires: usize,
    check: check::LogicCheck,
    samples: check::LogicSamples,
    image: String,
    previous_image: Option<String>,
    highlights: Vec<LogicArea>,
    input_areas: Vec<LogicArea>,
}
#[derive(Serialize, ts_rs::TS)]
struct LogicArea {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
impl LogicArea {
    fn of(b: &crate::documents::interfaces::routing::Bounds, view: Viewport, margin: i32) -> Self {
        Self {
            x: f64::from(b.x - view.x - margin) / f64::from(view.width),
            y: f64::from(b.y - view.y - margin) / f64::from(view.height),
            width: f64::from(b.width + margin * 2) / f64::from(view.width),
            height: f64::from(b.height + margin * 2) / f64::from(view.height),
        }
    }
}
struct Prepared {
    token: String,
    folder: Option<String>,
    id: String,
    revision: String,
    circuit: String,
    destination: String,
    path: Option<PathBuf>,
    dependencies: BTreeMap<PathBuf, String>,
    edit: PreparedEdit,
    trial: trial::Trial,
    pin_names: pin_names::PinNames,
}
#[derive(Default)]
pub(crate) struct Previews(VecDeque<Arc<Prepared>>);

fn invalid(message: impl Into<String>) -> HostError {
    HostError::new(ErrorCode::InvalidCommand, message)
}
fn stale() -> HostError {
    HostError::new(ErrorCode::StaleRevision, "工程或预览已改变，请重新预览。")
}
impl Prepared {
    fn check(&self, doc: &Document, circuit: &str, folder: Option<&str>) -> Result<()> {
        if self.id != doc.id
            || self.revision != doc.revision()
            || self.circuit != circuit
            || self.path != doc.path
            || !self.edit.matches(doc)
            || self.folder.as_deref() != folder
        {
            return Err(stale());
        }
        source_ready(doc)?;
        if self.dependencies != revision_dependencies(&doc.snapshot())? {
            return Err(HostError::new(
                ErrorCode::DependencyChanged,
                "元件库已变化，请重新预览。",
            ));
        }
        Ok(())
    }
}

fn areas(
    before: &Board,
    after: &crate::documents::interfaces::routing::Scene,
    view: Viewport,
) -> Vec<LogicArea> {
    after
        .components
        .iter()
        .filter(|c| !before.scene.components.iter().any(|p| p.id == c.id))
        .map(|c| LogicArea::of(&c.bounds, view, 3))
        .collect()
}

impl Host {
    async fn logic_dependencies(&self, doc: &Document) -> Result<BTreeMap<PathBuf, String>> {
        let deps = self
            .native
            .lock()
            .await
            .refresh_dependencies(&doc.snapshot())?;
        if deps.values().any(|d| d == "missing") {
            return Err(HostError::new(
                ErrorCode::DependencyChanged,
                "项目缺少元件库，请先补齐依赖。",
            ));
        }
        Ok(deps)
    }
    async fn logic_board(&self, doc: &Document, circuit: &str) -> Result<Board> {
        source_ready(doc)?;
        let observation = self
            .native
            .lock()
            .await
            .observe(&doc.snapshot(), circuit)
            .await?;
        Board::read(doc, circuit, &observation, None)
    }
    pub(crate) async fn read_logic(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        pin_names: pin_names::PinNames,
    ) -> Result<LogicRead> {
        let doc = self.checked_document(id, revision).await?;
        let named = pin_names::named(&doc, circuit, &pin_names)?;
        let board = self.logic_board(&named, circuit).await?;
        self.revision_at(id, revision).await?;
        Ok(board.read)
    }
    pub(crate) async fn preview_logic(
        &self,
        id: &str,
        revision: &str,
        source: &str,
        new_circuit: Option<String>,
        draft: LogicDraft,
        pin_names: pin_names::PinNames,
    ) -> Result<LogicPreview> {
        let doc = self.checked_document(id, revision).await?;
        let folder = self.folder.lock().await.as_ref().map(|f| f.id.clone());
        let deps = self.logic_dependencies(&doc).await?;
        let circuit = new_circuit.as_deref().unwrap_or(source);
        let named = if let Some(name) = &new_circuit {
            if !pin_names.is_empty() {
                return Err(invalid("新建子电路时不能更改原图的引脚名称。"));
            }
            if name.trim() != name || name.chars().any(char::is_control) {
                return Err(invalid("子电路名称不能包含控制字符或首尾空格。"));
            }
            std::borrow::Cow::Owned(doc.preview(
                revision,
                source,
                Edit::AddCircuit { name: name.clone() },
            )?)
        } else {
            pin_names::named(&doc, source, &pin_names)?
        };
        let board = self.logic_board(&named, circuit).await?;
        if board.read.feedback {
            return Err(invalid(
                "本页可能有反馈回路。逐组核对无法保证运行中的行为，请先断开反馈或单独生成组合模块。",
            ));
        }
        let (draft, built) =
            tokio::task::spawn_blocking(move || spec::build(&draft).map(|built| (draft, built)))
                .await
                .map_err(|_| invalid("未能完成综合，请简化表达式后重试。"))??;
        board.check(&draft)?;
        let mut plan = layout::plan(&board, &built.circuit, draft.nand_only, &built.shared)?;
        board.check_labels(&plan.edits)?;
        // Native placement checks must run on the empty destination. The
        // source can have an unrelated component at the same coordinates.
        let destination = new_circuit.as_ref().map(|_| named.snapshot());
        plan.edits = self
            .resolve_batch(id, revision, circuit, plan.edits, destination.as_ref())
            .await?;
        let (candidate, edit) = if new_circuit.is_some() {
            doc.prepare_new_circuit(
                revision,
                source,
                circuit,
                plan.edits.clone(),
                "生成组合逻辑",
            )?
        } else {
            doc.prepare_edit(
                revision,
                circuit,
                Edit::Batch {
                    edits: pin_names::edits(&pin_names)
                        .chain(plan.edits.iter().cloned())
                        .collect(),
                },
                "生成组合逻辑",
            )?
        };
        let old = named.circuit_view(circuit)?.ok_or_else(stale)?;
        let next = candidate.circuit_view(circuit)?.ok_or_else(stale)?;
        // Even an electrically equivalent split would change how the old
        // document selects and edits wires. Refuse it for this operation.
        if !old
            .wires
            .iter()
            .all(|w| next.wires.iter().any(|n| n.from == w.from && n.to == w.to))
        {
            return Err(invalid("新增连线会分割原有导线，请给接点留出空间。"));
        }
        let snapshot = candidate.snapshot();
        let (view, highlights, input_areas) = {
            let mut native = self.native.lock().await;
            let obs = native.observe(&snapshot, circuit).await?;
            let after = binding::scene(&candidate, circuit, &obs)?;
            check::connections(&board, &after, &draft.outputs, &plan)?;
            let (view, complete) = viewport_fit(&obs);
            if !complete {
                return Err(invalid("电路超出可完整预览的画面，请拆分输出。"));
            }
            let highlights = areas(&board, &after, view);
            if highlights
                .iter()
                .any(|r| r.x < 0. || r.y < 0. || r.x + r.width > 1. || r.y + r.height > 1.)
            {
                return Err(invalid("生成范围超出可预览画面，请拆分输出。"));
            }
            let pins = if board.read.blank {
                &draft.inputs
            } else {
                &board.read.inputs
            };
            (
                trial::detailed(view),
                highlights,
                trial::pins(&after, &obs, view, pins)?,
            )
        };
        let (mut check, samples) = self
            .check_logic(
                &named,
                &candidate,
                circuit,
                &board,
                &draft,
                &built.functions,
            )
            .await?;
        // Labels can affect the appearance of a subcircuit in its callers.
        // Compare those callers to the *actual* pre-edit document.
        check.parents = self
            .check_parents(&doc, &candidate, circuit, &board.read.parents)
            .await?;
        let trial = trial::Trial::new(view, board.read.blank, &check, &samples, &built.functions);
        let (image, previous_image) = {
            let mut native = self.native.lock().await;
            let image = trial
                .draw(&mut native, &candidate, circuit, 0, false)
                .await?;
            let previous = if board.read.blank {
                None
            } else {
                Some(trial.draw(&mut native, &named, circuit, 0, true).await?)
            };
            (image, previous)
        };
        let preview_id = uuid::Uuid::new_v4().to_string();
        let prepared = Prepared {
            token: preview_id.clone(),
            folder,
            id: id.into(),
            revision: revision.into(),
            circuit: source.into(),
            destination: circuit.into(),
            path: doc.path.clone(),
            dependencies: deps,
            trial,
            pin_names,
            edit,
        };
        let folder = self.folder.lock().await;
        let workspace = self.workspace.lock().await;
        prepared.check(
            workspace.get(id)?,
            source,
            folder.as_ref().map(|f| f.id.as_str()),
        )?;
        let mut previews = self.logic_previews.lock().await;
        if previews.0.len() >= 8 {
            previews.0.pop_front();
        }
        previews.0.push_back(Arc::new(prepared));
        Ok(LogicPreview {
            preview_id,
            auto_save: self.auto_save_mode().applies(
                doc.path.as_deref(),
                folder.as_ref().is_some_and(|f| {
                    doc.path
                        .as_ref()
                        .is_some_and(|path| path.starts_with(&f.path))
                }),
            ),
            functions: built.functions,
            shared_outputs: built.shared.into_iter().collect(),
            check,
            samples,
            gates: plan.gates,
            tunnels: plan.tunnels,
            components: next.components.len() - old.components.len(),
            wires: next.wires.len() - old.wires.len(),
            image,
            previous_image,
            input_areas,
            highlights,
        })
    }
    pub(crate) async fn apply_logic(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        token: &str,
    ) -> Result<crate::EditResult> {
        let folder = self.folder.lock().await;
        let mut workspace = self.workspace.lock().await;
        let doc = workspace.get_mut(id)?;
        doc.check(revision)?;
        let mut previews = self.logic_previews.lock().await;
        let index = previews
            .0
            .iter()
            .position(|p| p.token == token)
            .ok_or_else(stale)?;
        let prepared = &previews.0[index];
        prepared.check(doc, circuit, folder.as_ref().map(|f| f.id.as_str()))?;
        let mut next = doc.clone();
        let outcome = next.apply_prepared(&prepared.edit)?;
        let change = next.view_change(revision, &outcome.changed_circuits)?;
        *doc = next;
        previews.0.retain(|p| p.id != id);
        Ok(edit_result(&outcome, change, false))
    }
}
