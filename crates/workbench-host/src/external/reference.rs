//! A quotation belongs to an opening of a document. Browsing, changing the
//! selection and advancing the clock never change what was quoted.
use super::Host;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};
use uuid::Uuid;
use vibe_circuit_document::{Document, Workspace, history::HistoryEntry};

const INVALID: &str = "选区已变化，请重新复制。";
const MAX_TEXT: usize = 1 << 20;
const MAX_IMAGE: usize = 4 << 20;
const MAX_TOTAL: usize = 32 << 20;
const MAX_QUOTES: usize = 64;

#[derive(Deserialize)]
struct Source {
    id: String,
    revision: String,
    root: String,
    instance: Vec<String>,
    circuit: String,
    selection: Vec<String>,
}

impl Source {
    fn matches(&self, doc: &Document) -> bool {
        if self.revision != doc.revision() || self.instance.len() > 64 {
            return false;
        }
        let mut name = self.root.clone();
        for id in &self.instance {
            let Ok(Some(parent)) = doc.circuit_view(&name) else {
                return false;
            };
            let Some(child) = parent
                .components
                .into_iter()
                .find(|c| c.id == *id && c.library.is_none())
            else {
                return false;
            };
            name = child.name;
        }
        if name != self.circuit {
            return false;
        }
        let Ok(Some(page)) = doc.circuit_view(&name) else {
            return false;
        };
        let ids: HashSet<_> = page
            .components
            .iter()
            .map(|c| &c.id)
            .chain(page.wires.iter().map(|w| &w.id))
            .collect();
        self.selection.iter().all(|s| ids.contains(s))
    }
}

struct Quote {
    id: String,
    doc: String,
    opening: Uuid,
    readers: Vec<Uuid>,
    data: String,
    png: Option<String>,
}

#[derive(Default)]
pub(super) struct References(VecDeque<Quote>);

impl References {
    fn get<'a, 'b>(
        &'a self,
        workspace: &'b Workspace,
        reader: Uuid,
        id: &str,
    ) -> Option<(&'a Quote, &'b Document)> {
        let quote = self
            .0
            .iter()
            .find(|q| q.id == id && q.readers.contains(&reader))?;
        let doc = workspace.get(&quote.doc).ok()?;
        (doc.instance() == quote.opening).then_some((quote, doc))
    }

    fn trim(&mut self) {
        while self.0.len() > MAX_QUOTES
            || self
                .0
                .iter()
                .map(|q| q.data.len() + q.png.as_ref().map_or(0, String::len))
                .sum::<usize>()
                > MAX_TOTAL
        {
            self.0.pop_front();
        }
    }
}

impl Host {
    /// Called only by the owning window, never through the SDK. Bind to
    /// grants existing at copy time, not to future occupants of this window.
    pub async fn copy_reference(
        &self,
        mut data: Value,
        readers: Vec<Uuid>,
    ) -> Result<String, &'static str> {
        if readers.is_empty() || data.to_string().len() > MAX_TEXT {
            return Err(INVALID);
        }
        if data["kind"] == "change" {
            const STALE: &str = "找不到这次改动，请从改动记录重新复制。";
            let id = data["id"].as_str().ok_or(STALE)?;
            let entry = data["entry"].as_str().ok_or(STALE)?;
            let doc = self
                .workspace
                .lock()
                .await
                .get(id)
                .map_err(|_| STALE)?
                .clone();
            if data["revision"] != doc.revision() {
                return Err(STALE);
            }
            let (entry, _, _) = self
                .history_store()
                .resolve(id, entry, false)
                .map_err(|_| STALE)?;
            let label = data["label"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&entry.title);
            return Ok(self.quote_change(&doc, &entry, label, readers));
        }
        let source: Source = serde_json::from_value(data.clone()).map_err(|_| INVALID)?;
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(&source.id).map_err(|_| INVALID)?;
        if !source.matches(doc) {
            return Err(INVALID);
        }
        data.as_object_mut().ok_or(INVALID)?.retain(|key, _| {
            matches!(
                key.as_str(),
                "revision"
                    | "root"
                    | "circuit"
                    | "instance"
                    | "selection"
                    | "bounds"
                    | "label"
                    | "items"
                    | "sample"
            )
        });
        Ok(self.quote(doc, data, readers))
    }

    // Bind only this journal entry, never a revision lookup or a history
    // list. The publishing document may already have advanced by now.
    pub(super) fn quote_change(
        &self,
        doc: &Document,
        entry: &HistoryEntry,
        label: &str,
        readers: Vec<Uuid>,
    ) -> String {
        self.quote(
            doc,
            json!({
                "kind":"change","entry":entry.id,"revision":entry.revision,"label":label
            }),
            readers,
        )
    }

    fn quote(&self, doc: &Document, mut data: Value, readers: Vec<Uuid>) -> String {
        let mut state = self.programs.lock();
        let id = loop {
            let id = Uuid::new_v4().simple().to_string()[..12].to_owned();
            if !state.references.0.iter().any(|q| q.id == id) {
                break id;
            }
        };
        data["id"] = json!(id);
        data["document"] = json!(doc.instance());
        state.references.0.push_back(Quote {
            id: id.clone(),
            doc: doc.id.clone(),
            opening: doc.instance(),
            readers,
            data: data.to_string(),
            png: None,
        });
        state.references.trim();
        id
    }

    // The canvas captures the pixels on copy. PNG encoding can outlive
    // an edit, a tab switch or even a close/reopen of the same path.
    pub fn copy_reference_image(&self, id: &str, image: String) -> Result<(), &'static str> {
        if image.len() > MAX_IMAGE.div_ceil(3) * 4
            || !STANDARD.decode(&image).is_ok_and(|bytes| {
                bytes.len() <= MAX_IMAGE && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            })
        {
            return Err("无法读取选区图片。");
        }
        let mut state = self.programs.lock();
        let quote = state
            .references
            .0
            .iter_mut()
            .find(|r| r.id == id && r.png.is_none())
            .ok_or(INVALID)?;
        quote.png = Some(image);
        state.references.trim();
        Ok(())
    }

    /// Read-only. Do not attach to, activate, or even load a circuit to answer.
    pub async fn read_reference(&self, reader: Uuid, id: &str, image: bool) -> Option<Value> {
        let workspace = self.workspace.lock().await;
        let state = self.programs.lock();
        let (quote, doc) = state.references.get(&workspace, reader, id)?;
        let mut result: Value = serde_json::from_str(&quote.data).ok()?;
        result["status"] = json!(if result["revision"] != doc.revision() {
            "changed"
        } else if workspace.active.as_ref() != Some(&doc.id)
            || !state.view.as_ref().is_some_and(|v| v.id == doc.id
                && v.path == doc.path
                && v.revision == doc.revision())
        {
            "inactive"
        } else {
            "current"
        });
        if image && let Some(png) = &quote.png {
            result["png"] = json!(png);
        }
        Some(result)
    }

    /// Read one historic edit and a consistent snapshot of today's source.
    /// No file or library is loaded and no program is attached. Only a
    /// requested definition crosses the connection, even for large projects.
    pub async fn read_change(
        &self,
        reader: Uuid,
        id: &str,
        circuit: Option<&str>,
    ) -> Option<Value> {
        let (mut result, current) = {
            let workspace = self.workspace.lock().await;
            let state = self.programs.lock();
            let (quote, doc) = state.references.get(&workspace, reader, id)?;
            let data: Value = serde_json::from_str(&quote.data).ok()?;
            if data["kind"] != "change" {
                return None;
            }
            (data, doc.clone())
        };
        result.as_object_mut()?.remove("revision");
        let (_, before, after) = self
            .history_store()
            .resolve(&current.id, result["entry"].as_str()?, true)
            .ok()?;
        let after = after.document(&current.id).ok()?;
        // An opening has no predecessor. Use the same baseline as HistoryReview.
        let before = before.map(|s| s.document(&current.id)).transpose().ok()?;
        let before = before.as_ref().unwrap_or(&after);
        let version = |doc: &Document| {
            let mut data = json!({"revision":doc.revision()});
            if let Some(name) = circuit {
                data["xml"] = json!(doc.circuit_xml(name));
            }
            data
        };
        if let Some(name) = circuit {
            result["circuit"] = json!(name);
        }
        result["changedCircuits"] = json!(after.changed_circuits_since(before));
        result["currentChangedCircuits"] = json!(current.changed_circuits_since(&after));
        result["before"] = version(before);
        result["after"] = version(&after);
        result["current"] = version(&current);
        Some(result)
    }
}
