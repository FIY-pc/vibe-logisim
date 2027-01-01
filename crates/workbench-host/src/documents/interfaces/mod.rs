//! Frozen symbol drafts. Only a matching, natively checked preview may publish a revision.
mod mouse;
pub(crate) mod routing;
use crate::{Host, Result, value};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::PathBuf,
};
use vibe_circuit_document::{
    Document, Edit, Revision, SourceStatus, SymbolDraft, digest,
    symbol::{self, Symbol},
};
use vibe_logisim_runtime::{Native, Viewport, encode_xml};
use xmltree::Element;

#[derive(Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceRead {
    #[serde(flatten)]
    pub symbol: Symbol,
    pub id: String,
    pub revision: String,
    pub circuit: String,
    pub new_pin_location: vibe_circuit_document::Point,
}
#[derive(Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceImpact {
    pub circuit: String,
    pub instances: usize,
    pub moved_ports: usize,
    pub detached_ports: usize,
}
#[derive(Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InterfacePreview {
    pub preview_id: String,
    pub id: String,
    pub revision: String,
    pub circuit: String,
    pub impacts: Vec<InterfaceImpact>,
    pub ports: usize,
    pub added_ports: usize,
    pub removed_ports: usize,
    pub changed: bool,
}
#[derive(Clone)]
struct Prepared {
    result: InterfacePreview,
    draft_digest: String,
    candidate: Document,
    path: Option<PathBuf>,
    dependencies: BTreeMap<PathBuf, String>,
}
#[derive(Default)]
pub(crate) struct Previews {
    items: VecDeque<Prepared>,
}
pub(crate) fn source_ready(doc: &Document) -> Result<()> {
    if !matches!(
        doc.source_status(),
        SourceStatus::Untitled | SourceStatus::Unchanged { .. }
    ) {
        return Err("磁盘工程已改变，请先处理外部改动".into());
    }
    Ok(())
}
fn draft_digest(draft: &SymbolDraft) -> Result<String> {
    let bytes = serde_json::to_vec(draft).map_err(|e| e.to_string())?;
    if bytes.len() > 1_000_000 {
        return Err("封装草稿超过大小限制".into());
    }
    Ok(digest(&bytes))
}
async fn native_symbol(native: &mut Native, revision: &Revision, circuit: &str) -> Result<Symbol> {
    let interface = native.interface(revision, circuit).await?;
    Ok(symbol::read(&interface).map_err(|e| e.to_string())?)
}
fn candidate(doc: &Document, root: &Element) -> Result<Document> {
    let mut result = Document::from_bytes(
        doc.view().map_err(|e| e.to_string())?.name,
        doc.path.clone(),
        encode_xml(root)?,
        false,
    )
    .map_err(|e| e.to_string())?;
    result.id = format!("{}-interface", doc.id);
    Ok(result)
}
impl Host {
    async fn interface_document(&self, id: &str, revision: &str) -> Result<Document> {
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id).map_err(|e| e.to_string())?;
        doc.check(revision).map_err(|e| e.to_string())?;
        source_ready(doc)?;
        Ok(doc.clone())
    }
    pub(crate) async fn read_interface(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
    ) -> Result<Value> {
        let doc = self.interface_document(id, revision).await?.snapshot();
        let mut native = self.native.lock().await;
        let symbol = native_symbol(&mut native, &doc, circuit).await?;
        let observation = native.observe(&doc, circuit).await?;
        let bounds = &observation["focus"]["bounds"];
        let y = bounds["y"].as_i64().unwrap_or(0) + bounds["height"].as_i64().unwrap_or(0);
        drop(native);
        self.interface_document(id, revision).await?;
        value(InterfaceRead {
            symbol,
            id: id.into(),
            revision: revision.into(),
            circuit: circuit.into(),
            new_pin_location: vibe_circuit_document::Point {
                x: 100,
                y: ((y.div_euclid(10) + 6) * 10).clamp(0, 6000) as i32,
            },
        })
    }
    pub(crate) async fn preview_interface(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        draft: &SymbolDraft,
    ) -> Result<Value> {
        let fingerprint = draft_digest(draft)?;
        let doc = self.interface_document(id, revision).await?;
        let dependencies = self.dependencies(&doc)?;
        let current = doc.snapshot();
        let mut native = self.native.lock().await;
        let before = native_symbol(&mut native, &current, circuit).await?;
        let mut root = Element::parse(doc.bytes()).map_err(|e| e.to_string())?;
        let updated =
            symbol::write(&mut root, circuit, &before, draft).map_err(|e| e.to_string())?;
        let detached: BTreeSet<_> = before
            .draft
            .ports
            .iter()
            .filter(|p| updated.get(&p.id).is_none_or(|p| p.disconnect))
            .map(|p| p.id.clone())
            .collect();
        let initial = candidate(&doc, &root)?.snapshot();
        let proposed = native_symbol(&mut native, &initial, circuit).await?;

        let change = vibe_logisim_runtime::interface_change::InterfaceChange {
            before: &before,
            proposed: &proposed,
            circuit,
            detached: &detached,
        };
        let plan = change.prepare(&mut native, &current, &initial).await?;
        for (name, segments) in &plan.wires {
            symbol::set_wires(&mut root, name, segments).map_err(|e| e.to_string())?;
        }
        let mut final_doc = candidate(&doc, &root)?;
        // Reading an unchanged default symbol must not publish serialization or appearance changes.
        if *draft == before.draft {
            final_doc = doc.clone();
        }
        let final_revision = final_doc.snapshot();

        change.verify(&mut native, &final_revision, &plan).await?;
        let impacts = plan
            .impacts
            .into_iter()
            .map(|p| InterfaceImpact {
                circuit: p.circuit,
                instances: p.instances,
                moved_ports: p.moved_ports,
                detached_ports: p.detached_ports,
            })
            .collect();
        let accepted = native_symbol(&mut native, &final_revision, circuit).await?;
        symbol::assert_accepted(draft, &updated, &accepted).map_err(|e| e.to_string())?;
        drop(native);
        let current = self.interface_document(id, revision).await?;
        if current.path != doc.path || dependencies != self.dependencies(&current)? {
            return Err("文档位置或组件库已改变，请重新预览".into());
        }
        let old_ids: BTreeSet<_> = before.draft.ports.iter().map(|p| p.id.as_str()).collect();
        let new_ids: BTreeSet<_> = updated.keys().map(String::as_str).collect();
        let result = InterfacePreview {
            preview_id: uuid::Uuid::new_v4().to_string(),
            id: id.into(),
            revision: revision.into(),
            circuit: circuit.into(),
            impacts,
            ports: updated.len(),
            added_ports: new_ids.difference(&old_ids).count(),
            removed_ports: old_ids.difference(&new_ids).count(),
            changed: final_doc.revision() != revision,
        };
        let mut previews = self.interface_previews.lock().await;
        previews.items.push_back(Prepared {
            result: result.clone(),
            draft_digest: fingerprint,
            candidate: final_doc,
            path: doc.path,
            dependencies,
        });
        while previews.items.len() > 6 {
            previews.items.pop_front();
        }
        value(result)
    }
    pub(crate) async fn apply_interface(
        &self,
        id: &str,
        revision: &str,
        circuit: &str,
        preview_id: &str,
        draft: &SymbolDraft,
    ) -> Result<Value> {
        let fingerprint = draft_digest(draft)?;
        let mut workspace = self.workspace.lock().await;
        let current = workspace.get_mut(id).map_err(|e| e.to_string())?;
        current.check(revision).map_err(|e| e.to_string())?;
        source_ready(current)?;
        let mut previews = self.interface_previews.lock().await;
        let index = previews
            .items
            .iter()
            .position(|p| p.result.preview_id == preview_id)
            .ok_or("封装预览已失效，请重新预览")?;
        let prepared = &previews.items[index];
        if prepared.result.id != id
            || prepared.result.revision != revision
            || prepared.result.circuit != circuit
            || prepared.draft_digest != fingerprint
            || prepared.path != current.path
        {
            return Err("封装草稿或工程已经改变，请重新预览".into());
        }
        if prepared.dependencies != self.dependencies(current)? {
            return Err("组件库已改变，请重新预览".into());
        }
        if prepared.result.changed {
            current
                .edit(
                    revision,
                    circuit,
                    Edit::Replace {
                        xml: String::from_utf8(prepared.candidate.bytes().to_vec())
                            .map_err(|e| e.to_string())?,
                        title: Some("修改封装与接口".into()),
                    },
                )
                .map_err(|e| e.to_string())?;
        }
        previews.items.remove(index);
        value(current.view().map_err(|e| e.to_string())?)
    }
    pub(crate) async fn render_interface(
        &self,
        id: &str,
        revision: &str,
        preview_id: &str,
        circuit: &str,
    ) -> Result<Value> {
        let current = self.interface_document(id, revision).await?;
        let prepared = self
            .interface_previews
            .lock()
            .await
            .items
            .iter()
            .find(|p| {
                p.result.preview_id == preview_id
                    && p.result.id == id
                    && p.result.revision == revision
            })
            .cloned()
            .ok_or("封装预览已失效，请重新预览")?;
        if prepared.path != current.path {
            return Err("文档位置已改变，请重新预览".into());
        }
        if prepared.dependencies != self.dependencies(&current)? {
            return Err("组件库已改变，请重新预览".into());
        }
        if !prepared.result.impacts.iter().any(|i| i.circuit == circuit) {
            return Err("预览不包含这个电路".into());
        }
        let candidate = prepared.candidate.snapshot();
        let mut native = self.native.lock().await;
        let observed = native.observe(&candidate, circuit).await?;
        let b = &observed["focus"]["bounds"];
        let width = (b["width"].as_u64().unwrap_or(0) + 48).max(160);
        let height = (b["height"].as_u64().unwrap_or(0) + 48).max(100);
        let viewport = Viewport {
            x: (b["x"].as_i64().unwrap_or(0) - 24)
                .try_into()
                .map_err(|_| "预览范围过大")?,
            y: (b["y"].as_i64().unwrap_or(0) - 24)
                .try_into()
                .map_err(|_| "预览范围过大")?,
            width: width.try_into().map_err(|_| "预览范围过大")?,
            height: height.try_into().map_err(|_| "预览范围过大")?,
            scale: (1400. / width as f64).min(900. / height as f64).min(2.),
        };
        Ok(json!({"image":native.render(&candidate,circuit,viewport).await?,"circuit":circuit}))
    }
}
