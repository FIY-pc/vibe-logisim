//! One dedicated Java worker per frozen experiment. A lost worker must
//! fail a subsequent command, never silently restart from tick zero.
use crate::run::{Action, DeviceKind, Start};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use vibe_circuit_document::{Document, Revision};
use vibe_logisim_runtime::{Native, xml};

struct Experiment {
    runtime: Native,
    snapshot: Revision,
    spec: Start,
}
#[derive(Default)]
pub(super) struct Experiments(HashMap<String, Experiment>);
impl Experiments {
    pub fn contains(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }
    pub async fn shutdown(&mut self) {
        for (_, mut run) in self.0.drain() {
            run.runtime.shutdown().await;
        }
    }
    pub async fn start(
        &mut self,
        doc: &Document,
        req: &Value,
        runtime: Native,
    ) -> Result<Value, String> {
        let spec = Start::deserialize(req).map_err(|e| e.to_string())?;
        if spec
            .drives
            .keys()
            .chain(spec.observe.keys())
            .any(|k| k.trim().is_empty())
        {
            return Err("Input and watch names cannot be empty.".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut run = Experiment {
            runtime,
            snapshot: doc.snapshot(),
            spec,
        };
        let response = run.execute(&id, req).await;
        if response.is_ok() {
            self.0.insert(id, run);
        } else {
            run.runtime.shutdown().await;
        }
        response
    }
    pub async fn command(&mut self, req: &Value) -> Result<Value, String> {
        let id = req["run"].as_str().ok_or("Missing experiment ID.")?;
        if req["op"] == "stop" {
            let mut run = self.0.remove(id).ok_or("Experiment not found.")?;
            run.runtime.shutdown().await;
            return Ok(json!({"run":id,"stopped":true}));
        }
        self.0
            .get_mut(id)
            .ok_or("Experiment not found.")?
            .execute(id, req)
            .await
    }
}
impl Experiment {
    async fn execute(&mut self, id: &str, req: &Value) -> Result<Value, String> {
        let op = req["op"].as_str().ok_or("Invalid operation.")?;
        let mut attrs = vec![("op", op.into())];
        let mut actions = vec![];
        let instances = |path: &[String]| {
            path.iter()
                .map(|s| xml("instance", &[("id", s.clone())], vec![]))
                .collect()
        };
        let mut values = None;
        if op == "start" {
            values = Some(self.spec.initial.clone());
            attrs.push(("circuit", self.spec.circuit.clone()));
            let libraries = self.snapshot.libraries();
            for header in self.snapshot.circuit_headers() {
                if let Some(sheet) = self
                    .snapshot
                    .circuit_view(&header.name)
                    .map_err(|e| e.to_string())?
                {
                    for attrs in
                        vibe_logisim_runtime::simulation::mouse_bindings(&sheet, &libraries)
                    {
                        actions.push(xml("mouse-source", &attrs, vec![]));
                    }
                    for part in &sheet.components {
                        if let Some(attrs) =
                            vibe_logisim_runtime::simulation::display_binding(&sheet.name, part)
                        {
                            actions.push(xml("display", &attrs, vec![]));
                        }
                    }
                }
            }
            for drive in self.spec.drives.values() {
                let (path, component) = drive.address()?;
                actions.push(xml(
                    "drive",
                    &[("component", component.to_string())],
                    instances(path),
                ));
            }
            for probe in self.spec.observe.values() {
                let path = instances(&probe.path);
                actions.push(xml(
                    "probe",
                    &[
                        ("component", probe.component.clone()),
                        ("port", probe.port.to_string()),
                    ],
                    path,
                ));
            }
        } else {
            match Action::deserialize(req).map_err(|e| e.to_string())? {
                Action::Tick { count } => attrs.push(("count", count.to_string())),
                Action::Until {
                    signal,
                    value,
                    limit,
                } => {
                    let index = self
                        .spec
                        .observe
                        .keys()
                        .position(|k| k == &signal)
                        .ok_or_else(|| format!("Watch not found: {signal}"))?;
                    attrs.extend([("index", index.to_string()), ("limit", limit.to_string())]);
                    if let Some(target) = value {
                        attrs.push(("value", target.to_string()));
                    }
                }
                Action::Set { values: next } => values = Some(next),
                Action::Reset { initial } => {
                    values = Some(initial.unwrap_or_else(|| self.spec.initial.clone()))
                }
                Action::Device { target } => {
                    target.kind.check()?;
                    let kind = match target.kind {
                        DeviceKind::Memory { offset, count } => {
                            attrs.extend([
                                ("offset", offset.to_string()),
                                ("count", count.to_string()),
                            ]);
                            "memory"
                        }
                        DeviceKind::Display => "display",
                        DeviceKind::Vram => "vram",
                        DeviceKind::Registers => "registers",
                        DeviceKind::Matrix => "matrix",
                    };
                    attrs.extend([("component", target.component), ("kind", kind.to_string())]);
                    actions = instances(&target.path);
                }
                Action::Read => {}
                Action::Stop => return Err("This experiment has ended.".into()),
            }
        }
        if let Some(values) = values {
            for (name, value) in values {
                let index = self
                    .spec
                    .drives
                    .keys()
                    .position(|k| k == &name)
                    .ok_or_else(|| format!("Input not found: {name}"))?;
                actions.push(xml(
                    "set",
                    &[("index", index.to_string()), ("value", value.to_string())],
                    vec![],
                ));
            }
        }
        let data = self
            .runtime
            .request(&self.snapshot, xml("experiment", &attrs, actions))
            .await?;
        let mut parts = std::str::from_utf8(&data)
            .map_err(|e| e.to_string())?
            .split_whitespace();
        let ticks = parts
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or("Missing tick count.")?;
        if op == "device" {
            let tag = parts.next().ok_or("Missing device read result.")?;
            let values = match tag {
                "unsupported" | "empty" => Value::Null,
                "memory" => json!(
                    parts
                        .map(str::parse::<u32>)
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| e.to_string())?
                ),
                "vram" => Value::String(
                    parts
                        .next()
                        .ok_or("Missing video memory contents.")?
                        .to_owned(),
                ),
                "display" | "registers" | "matrix" => json!(
                    parts
                        .map(|v| (v != "-").then(|| v.to_ascii_lowercase()))
                        .collect::<Vec<_>>()
                ),
                _ => return Err("Invalid device read result.".into()),
            };
            return Ok(
                json!({"run":id,"engine":"compatibility","revision":self.snapshot.revision(),"ticks":ticks,"supported":tag!="unsupported","values":values}),
            );
        }
        let timeout = parts
            .next()
            .and_then(|s| s.parse::<bool>().ok())
            .ok_or("Missing wait result.")?;
        let mut signals = json!({});
        for k in self.spec.observe.keys() {
            signals[k] = json!(
                parts
                    .next()
                    .ok_or("Missing signal value.")?
                    .to_ascii_lowercase()
            );
        }
        let mut out = json!({"run":id,"engine":"compatibility","revision":self.snapshot.revision(),"ticks":ticks,"signals":signals});
        out["clocked"] = json!(
            parts
                .next()
                .and_then(|s| s.parse::<bool>().ok())
                .ok_or("Missing clock information.")?
        );
        if op == "until" {
            out["timeout"] = json!(timeout);
        }
        Ok(out)
    }
}
