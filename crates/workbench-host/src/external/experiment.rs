//! One lab per approved snapshot. Experiments are independent of each
//! other and of the window. No route to the file SDK's edit/save commands.
use super::{Context, Host, Result, STALE, ports::Page};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};
use vibe_circuit_document::{Circuit, Component, Document, Revision};
use vibe_circuit_services::{
    Experiments, fragment,
    run::{Device, Drive},
};
use vibe_logisim_runtime::{Launcher, Native};

pub(super) struct Lab {
    pub scope: uuid::Uuid,
    pub ports: Mutex<Option<Page>>,
    state: Mutex<State>,
    slots: Arc<Semaphore>,
}

impl Default for Lab {
    fn default() -> Self {
        Self {
            scope: uuid::Uuid::new_v4(),
            ports: Mutex::default(),
            state: Mutex::default(),
            slots: Arc::new(Semaphore::new(2)),
        }
    }
}

impl Lab {
    /// A candidate cannot borrow a live experiment, port page or fragment.
    /// It does share the grant's total budget for active simulations.
    pub(super) fn fork(&self) -> Arc<Self> {
        Arc::new(Self {
            slots: self.slots.clone(),
            ..Self::default()
        })
    }
}

struct Active {
    _slot: OwnedSemaphorePermit,
    root: String,
    source: Revision,
    sheets: BTreeMap<String, Circuit>,
}

// A library's public ports are visible. Its definition and nested parts
// are outside the grant, even with a guessed placement id. Always check
// the revision this run started with, including a superseded fragment.
impl Active {
    fn part(&mut self, path: &[String], id: &str) -> Result<&Component> {
        if path.len() > 32 {
            return Err(INVALID);
        }
        let mut name = self.root.clone();
        for step in path {
            let instance = self.sheets[&name]
                .components
                .iter()
                .find(|c| c.id == *step && c.library.is_none())
                .ok_or(INVALID)?;
            name = instance.name.clone();
            if !self.sheets.contains_key(&name) {
                let sheet = self
                    .source
                    .circuit_view(&name)
                    .map_err(|_| INVALID)?
                    .ok_or(INVALID)?;
                self.sheets.insert(name.clone(), sheet);
            }
        }
        self.sheets[&name]
            .components
            .iter()
            .find(|part| part.id == id)
            .ok_or(INVALID)
    }
}

#[derive(Default)]
struct State {
    active: BTreeMap<String, Active>,
    runs: Experiments,
    prepared: Option<Prepared>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Experiment {
    /// Private candidate ID from propose_edits(previewOnly=true). Omit for the original.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::candidate_id"
    )]
    pub(super) candidate: Option<String>,
    /// Scope shared by all definitions in the same inspect_circuit snapshot.
    scope: String,
    action: Action,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Watch {
    /// Local subcircuit placement IDs, from the root toward the terminal.
    #[serde(default)]
    path: Vec<String>,
    component: String,
    port: u32,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Input {
    component: String,
    port: u32,
}

/// At most one disposable preview per grant. A newer selection replaces
/// the preview, never an experiment already running against its own copy.
struct Prepared {
    token: String,
    circuit: String,
    document: Document,
    ports: Page,
}

impl Prepared {
    async fn create(
        doc: &Document,
        circuit: String,
        keep: Vec<String>,
        pins: Vec<Input>,
        native: &mut Native,
    ) -> Result<Self> {
        if keep.is_empty()
            || keep.len() > 4096
            || pins.len() > 128
            || keep.iter().any(|id| id.is_empty() || id.len() > 128)
            || pins
                .iter()
                .any(|p| p.port > 65535 || p.component.len() > 128)
        {
            return Err(INVALID);
        }
        let n = keep.len();
        let ids: BTreeSet<_> = keep.into_iter().collect();
        if ids.len() != n || pins.iter().any(|p| !ids.contains(&p.component)) {
            return Err(INVALID);
        }
        let mut document =
            fragment::snapshot(doc, &circuit, ids.clone(), vec![]).map_err(|_| INVALID)?;
        let mut ports = Page::observe(native, &document, &circuit, true).await?;
        if !pins.is_empty() {
            // The peer chooses terminals, never coordinates, attributes,
            // widths or a component factory. Only un-driven ports qualify.
            let inputs = ports.test_inputs(pins.iter().map(|p| (p.component.as_str(), p.port)))?;
            document = fragment::snapshot(doc, &circuit, ids, inputs).map_err(|_| INVALID)?;
            ports = Page::observe(native, &document, &circuit, true).await?;
        }
        Ok(Self {
            token: uuid::Uuid::new_v4().to_string(),
            circuit,
            document,
            ports,
        })
    }

    fn page(&self, offset: usize) -> Result<Value> {
        let mut page = self.ports.slice(offset, 100, &self.token, true)?;
        page["revision"] = Value::String(self.document.revision());
        Ok(page)
    }
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    /// Temporary selection in a local definition. Keep lists component and
    /// wire IDs. Optional pins identify free input terminals on that selection.
    Fragment {
        circuit: String,
        keep: Vec<String>,
        #[serde(default)]
        pins: Vec<Input>,
    },
    /// Continue a paginated fragment observation.
    Page {
        fragment: String,
        offset: usize,
    },
    /// Fresh state. Bind aliases to root inputs/buttons and observed terminals.
    Start {
        circuit: String,
        engine: String,
        drives: BTreeMap<String, Drive>,
        /// Root input pin aliases only. Installed before first propagation.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        initial: BTreeMap<String, u32>,
        observe: BTreeMap<String, Watch>,
        /// Omit for an ordinary whole-circuit experiment.
        #[serde(skip_serializing_if = "Option::is_none")]
        fragment: Option<String>,
    },
    /// Read a supported device at this stable instant, without driving or advancing.
    Device {
        run: String,
        target: Device,
    },
    Read {
        run: String,
    },
    /// Apply together and settle once, without a tick.
    Set {
        run: String,
        values: BTreeMap<String, u32>,
    },
    Tick {
        run: String,
        count: u32,
    },
    /// Stop at a value or, when omitted, at the first stable change.
    Until {
        run: String,
        signal: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<u32>,
        limit: u32,
    },
    Reset {
        run: String,
        /// Omit to repeat the start values. An empty object restores defaults.
        #[serde(skip_serializing_if = "Option::is_none")]
        initial: Option<BTreeMap<String, u32>>,
    },
    Stop {
        run: String,
    },
}

const INVALID: &str = "请核对实验的电路、输入、观察端口和引擎。";
const FAILED: &str = "独立实验未完成，请核对输入、时钟和运行环境。";
const BUDGET: &str = "一次实验操作最多推进 65536 步。";
const NO_RUN: &str = "实验已结束或不属于本次连接。";
const LIMIT: &str = "请先结束一个已有的独立实验。";

impl Context {
    pub(super) async fn experiment(
        self: Arc<Self>,
        host: &Host,
        query: Experiment,
    ) -> Result<Value> {
        if query.scope != self.lab.scope.to_string() {
            return Err(STALE);
        }
        let launcher = if matches!(
            &query.action,
            Action::Start { .. } | Action::Fragment { .. }
        ) {
            Some(host.native.lock().await.launcher().clone())
        } else {
            None
        };
        // Native compilation and a long wait can use an entire CPU. Do not
        // occupy the window's async worker or hold an application lock.
        let handle = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || handle.block_on(self.execute(query, launcher)))
            .await
            .map_err(|_| FAILED)?
    }

    async fn execute(&self, query: Experiment, launcher: Option<Launcher>) -> Result<Value> {
        let mut state = self
            .lab
            .state
            .try_lock()
            .map_err(|_| "另一次实验操作尚未结束。")?;
        let mut req = serde_json::to_value(&query.action).map_err(|_| INVALID)?;
        match query.action {
            Action::Fragment {
                circuit,
                keep,
                pins,
            } => {
                let mut native = Native::with_launcher(launcher.ok_or(FAILED)?);
                let result = Prepared::create(&self.doc, circuit, keep, pins, &mut native).await;
                native.shutdown().await;
                let selected = result?;
                let first = selected.page(0)?;
                state.prepared = Some(selected);
                Ok(first)
            }
            Action::Page { fragment, offset } => state
                .prepared
                .as_ref()
                .filter(|p| p.token == fragment)
                .ok_or(INVALID)?
                .page(offset),
            Action::Start {
                circuit,
                engine,
                drives,
                initial,
                observe,
                fragment,
            } => {
                let slot = self
                    .lab
                    .slots
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| LIMIT)?;
                if !matches!(engine.as_str(), "auto" | "compatibility" | "rust")
                    || drives.len() > 128
                    || initial.keys().any(|name| !drives.contains_key(name))
                    || observe.len() > 128
                    || drives.values().collect::<BTreeSet<_>>().len() != drives.len()
                    || drives.keys().chain(observe.keys()).any(|k| {
                        k.trim().is_empty() || k.len() > 128 || k.chars().any(char::is_control)
                    })
                {
                    return Err(INVALID);
                }
                // A library's public ports are visible. Its definition and
                // nested parts are outside the grant, even with a guessed ID.
                let State {
                    prepared,
                    runs,
                    active,
                } = &mut *state;
                let doc = match fragment {
                    None => &self.doc,
                    Some(token) => {
                        req.as_object_mut().ok_or(INVALID)?.remove("fragment");
                        &prepared
                            .as_ref()
                            .filter(|p| p.token == token && p.circuit == circuit)
                            .ok_or(INVALID)?
                            .document
                    }
                };
                let root = doc
                    .circuit_view(&circuit)
                    .map_err(|_| INVALID)?
                    .ok_or(INVALID)?;
                let mut grant = Active {
                    _slot: slot,
                    source: doc.snapshot(),
                    root: circuit.clone(),
                    sheets: BTreeMap::from([(circuit.clone(), root)]),
                };
                let libraries = grant.source.libraries();
                for (alias, input) in &drives {
                    let (path, id) = input.address().map_err(|_| INVALID)?;
                    let part = grant.part(path, id)?;
                    if !matches!(part.name.as_str(), "Pin" | "Button")
                        || (!path.is_empty() && part.name != "Button")
                        || (initial.contains_key(alias) && part.name != "Pin")
                        || part.attributes.get("output").is_some_and(|v| v == "true")
                        || !libraries.iter().any(|(id, desc)| {
                            part.library.as_ref() == Some(id) && desc.starts_with('#')
                        })
                    {
                        return Err(INVALID);
                    }
                }
                for watch in observe.values() {
                    if watch.port > 65535 {
                        return Err(INVALID);
                    }
                    grant.part(&watch.path, &watch.component)?;
                }
                let launcher = launcher.ok_or(FAILED)?;
                let frame = runs
                    .start(doc, &req, || Native::with_launcher(launcher))
                    .await
                    .map_err(|_| INVALID)?;
                active.insert(frame["run"].as_str().ok_or(FAILED)?.to_owned(), grant);
                Ok(frame)
            }
            Action::Reset {
                initial: Some(values),
                ..
            } if values.len() > 128 => Err(INVALID),
            Action::Tick { count, .. } | Action::Until { limit: count, .. } if count > 65536 => {
                Err(BUDGET)
            }
            _ => {
                let id = req["run"].as_str().ok_or(NO_RUN)?;
                let grant = state.active.get_mut(id).ok_or(NO_RUN)?;
                if let Action::Device { target, .. } = &query.action {
                    let part = grant.part(&target.path, &target.component)?;
                    if let Some(library) = part.library.clone()
                        && !grant
                            .source
                            .libraries()
                            .iter()
                            .any(|(id, desc)| *id == library && desc.starts_with('#'))
                    {
                        return Err(INVALID);
                    }
                }
                let reply = state
                    .runs
                    .command(&self.doc, &req)
                    .await
                    .map_err(|_| FAILED)?;
                if matches!(query.action, Action::Stop { .. }) {
                    state.active.remove(id);
                }
                Ok(reply)
            }
        }
    }
}
