//! Compile a separate electrical model from a checked native snapshot.
//! Isolated checks and interactive input sessions never share stimuli.
pub mod clocked;
mod hierarchy;
mod interactive;
pub(crate) use interactive::{InputCircuit, InputLayout};
mod model;
mod projection;
mod terminals;
mod timing;
mod trace;
mod ttl;

pub use trace::{InputEvent, TraceWatch};
pub use ttl::ttl_gate_span;

use crate::{Native, Result, xml};
use logisim_core::{Bit, Circuit, Id, Value};
use logisim_sim::combinational::{CompiledCircuit, Source};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use vibe_circuit_document::Revision;

struct Plan {
    compiled: CompiledCircuit,
    circuit: Circuit,
    timing: timing::Timing,
    /// Multiple pins driven before settling need stricter timing checks.
    batch_error: Option<String>,
    ports: BTreeMap<String, Vec<Vec<u32>>>,
    drives: terminals::Drives,
    /// For a terminal three-state driver, the enable source and inactive level.
    disabled: BTreeMap<Id, (Source, Bit)>,
    rom_inputs: Vec<Source>,
    roms: BTreeMap<String, Id>,
    inputs: BTreeMap<String, (Id, u8)>,
    outputs: BTreeMap<String, Vec<terminals::Driver>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    runtime_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime_jar_sha256: Option<String>,
}

pub struct Evaluation {
    plan: Plan,
    pub runtime: Runtime,
}

pub(super) struct Cached {
    installed_digest: Option<String>,
    revision: Revision,
    circuit: String,
    evaluation: Arc<Evaluation>,
}

impl Native {
    pub(crate) fn evaluation_runtime(&mut self, revision: &Revision) -> Result<String> {
        if revision
            .libraries()
            .iter()
            .any(|(_, desc)| !desc.starts_with('#'))
        {
            return Err("外部库需要原版仿真".into());
        }
        self.pinned_runtime(revision)
    }

    pub(crate) fn pinned_runtime(&mut self, revision: &Revision) -> Result<String> {
        let (runtime, _) = self
            .facts()
            .runtime_for_version(revision.source_version().as_deref())?;
        let hash = self.files.get(&runtime, false)?.digest.clone();
        let lock: serde_json::Value =
            serde_json::from_str(include_str!("../../../../config/runtime-lock.json"))
                .map_err(|_| "无法核对运行时")?;
        if !["logisim.jar", "logisim-2.15"]
            .iter()
            .any(|name| lock["artifacts"][*name]["sha256"] == hash)
        {
            return Err("自定义运行时需要原版仿真".into());
        }
        Ok(hash)
    }

    /// Prepare a read-only calculation using the loaded runtime's actual
    /// connections. A failure means the caller should use the original
    /// verifier for the entire batch, with its original inputs and revision.
    pub async fn evaluation(
        &mut self,
        revision: &Revision,
        circuit: &str,
    ) -> Result<Arc<Evaluation>> {
        let hash = if self.builtin(revision) {
            None
        } else {
            Some(self.evaluation_runtime(revision)?)
        };
        if let Some(cached) = &self.evaluation
            && cached.circuit == circuit
            && cached.installed_digest == hash
            && cached.revision.document() == revision.document()
            && cached.revision.revision() == revision.revision()
            && cached.revision.name() == revision.name()
            && cached.revision.directory() == revision.directory()
            && cached.revision.bytes() == revision.bytes()
        {
            return Ok(cached.evaluation.clone());
        }
        // Keep the actual evaluator identity separate from the optional
        // runtime digest used to invalidate this cache.
        let local = if hash.is_none() || self.prefers_document(revision) {
            Some(compile(revision.clone(), circuit.to_owned(), None).await)
        } else {
            None
        };
        let evaluation = match local {
            Some(Ok(result)) => result,
            Some(Err(error)) if hash.is_none() => return Err(error),
            _ => {
                let bytes = self
                    .request(
                        revision,
                        xml("netlist", &[("circuit", circuit.into())], vec![]),
                    )
                    .await?;
                compile(
                    revision.clone(),
                    circuit.to_owned(),
                    Some((bytes, hash.clone().ok_or("运行时已改变")?)),
                )
                .await?
            }
        };
        self.evaluation = Some(Cached {
            installed_digest: hash,
            revision: revision.clone(),
            circuit: circuit.into(),
            evaluation: evaluation.clone(),
        });
        Ok(evaluation)
    }
}

async fn compile(
    source: Revision,
    root: String,
    original: Option<(Vec<u8>, String)>,
) -> Result<Arc<Evaluation>> {
    tokio::task::spawn_blocking(move || compile_model(source, root, original))
        .await
        .map_err(|_| "加速器编译失败")?
}

/// Exercise a fresh, isolated model without resolving a runtime, Java code or
/// any external libraries. This is a startup check, not a functional verdict.
pub fn trial_start(source: Revision, root: String) -> Result<()> {
    if source
        .libraries()
        .iter()
        .any(|(_, desc)| !desc.starts_with('#'))
    {
        return Err("外部组件库不自动试运行".into());
    }
    let model = compile_model(source, root, None)?;
    let inputs = model.plan.inputs.keys().map(|id| (id.clone(), 0)).collect();
    model.trace(2, &inputs, &[], &[], None)?;
    Ok(())
}

fn compile_model(
    source: Revision,
    root: String,
    original: Option<(Vec<u8>, String)>,
) -> Result<Arc<Evaluation>> {
    let (netlist, hash) = if let Some((bytes, digest)) = original {
        let ids = source.circuits().map_err(|e| e.to_string())?;
        (checked_netlist(&bytes, ids, &digest)?, Some(digest))
    } else {
        let design = crate::builtin::Library::simulation(&source, &root)?;
        (model::Netlist::builtin(&design)?, None)
    };
    let plan = projection::compile(netlist.expand(&root)?, projection::Mode::Isolated)?;
    Ok(Arc::new(Evaluation {
        plan,
        runtime: Runtime {
            runtime_version: netlist.runtime_version,
            runtime_jar_sha256: hash,
        },
    }))
}

fn checked_netlist(
    bytes: &[u8],
    ids: Vec<vibe_circuit_document::CircuitIds>,
    hash: &str,
) -> Result<model::Netlist> {
    let netlist: model::Netlist =
        serde_json::from_slice(bytes).map_err(|_| "原版未能完整提供连接信息")?;
    if netlist.runtime_jar_sha256 != hash {
        return Err("运行时已改变".into());
    }
    let mut verified = BTreeSet::new();
    for sheet in ids {
        if let Some(parts) = netlist.circuits.get(&sheet.name) {
            let mut expected: BTreeSet<_> = sheet.components.into_iter().collect();
            if !verified.insert(sheet.name)
                || expected.len() != parts.len()
                || parts.iter().any(|part| !expected.remove(&part.id))
            {
                return Err("载入后的元件与工程不一致".into());
            }
        }
    }
    if verified.len() != netlist.circuits.len() {
        return Err("载入后的电路与工程不一致".into());
    }
    Ok(netlist)
}

#[derive(Serialize)]
pub struct Signal {
    pub value: Option<u32>,
    pub bits: String,
}

impl From<Value> for Signal {
    fn from(value: Value) -> Self {
        // Same grouping, case and undefined numeric value as ITA's
        // Value.toDisplayString(2) and CircuitWorkbench.
        let mut bits = String::new();
        for index in (0..value.width()).rev() {
            bits.push(match value.bit(index) {
                Bit::One => '1',
                Bit::Zero => '0',
                Bit::Unknown => 'x',
                Bit::Error => 'E',
            });
            if index > 0 && index % 4 == 0 {
                bits.push(' ');
            }
        }
        Self {
            value: value.number(),
            bits,
        }
    }
}

impl Plan {
    // With an undefined address ITA retains the previous word, whereas a
    // stateless lookup produces x. Check even unobserved intermediate events.
    fn check_rom(&self, read: impl Fn(&Source) -> Option<Bit>) -> Result<()> {
        if self
            .rom_inputs
            .iter()
            .any(|source| !matches!(read(source), Some(Bit::Zero | Bit::One)))
        {
            return Err("ROM 地址或片选未定义，需要原版仿真".into());
        }
        Ok(())
    }
}

pub struct VectorSample {
    pub outputs: BTreeMap<String, Signal>,
    pub signals: BTreeMap<String, Signal>,
}

impl Evaluation {
    /// Rows are complete binary assignments. Compiled logic has no state
    /// or feedback, so an incremental evaluator produces fresh-row semantics.
    pub fn vectors<'a>(
        &self,
        rows: impl Iterator<Item = &'a BTreeMap<String, u32>>,
    ) -> Result<Vec<BTreeMap<String, Signal>>> {
        Ok(self
            .vectors_with_signals(rows, &[])?
            .into_iter()
            .map(|r| r.outputs)
            .collect())
    }

    pub fn vectors_with_signals<'a>(
        &self,
        rows: impl Iterator<Item = &'a BTreeMap<String, u32>>,
        watches: &[TraceWatch],
    ) -> Result<Vec<VectorSample>> {
        let plan = &self.plan;
        let probes = plan.watches(watches)?;
        if plan.timing.stateful {
            return Err("时序电路的逐行重置使用原版仿真".into());
        }
        let mut evaluator = plan.compiled.evaluator();
        let mut cache = plan.drives.cache();
        let mut inputs = BTreeMap::new();
        let mut result = Vec::new();
        for row in rows {
            if row.len() != plan.inputs.len() {
                return Err("输入引脚不匹配".into());
            }
            for (name, &(id, width)) in &plan.inputs {
                let &value = row.get(name).ok_or("缺少引脚输入")?;
                if width < 32 && value >= 1 << width {
                    return Err("输入值超出位宽".into());
                }
                inputs.insert((id, 0), Value::known(width, value));
            }
            evaluator
                .evaluate_cached(|port| inputs.get(&port).copied())
                .map_err(|_| "不能确定所有驱动值")?;
            let read = |source: &Source| {
                evaluator
                    .value(source.port)
                    .or_else(|| inputs.get(&source.port).copied())
                    .map(|value| value.bit(source.bit))
            };
            plan.check_rom(read)?;
            let mut outputs = BTreeMap::new();
            cache.fill(None);
            for (name, sources) in &plan.outputs {
                outputs.insert(name.clone(), plan.signal(sources, &mut cache, read)?);
            }
            let mut signals = BTreeMap::new();
            for (name, sources) in &probes {
                signals.insert(name.clone(), plan.signal(sources, &mut cache, read)?);
            }
            result.push(VectorSample { outputs, signals });
        }
        Ok(result)
    }
}
