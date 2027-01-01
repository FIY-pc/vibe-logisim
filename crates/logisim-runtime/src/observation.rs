//! A single, revision-scoped observation for callers that need native ports.
//! A measured sheet also has its electrical facts. The reverse is not true.
use crate::{Native, Result, Revision, timing, xml};
use serde_json::Value;
use std::path::PathBuf;

pub(super) struct Cached {
    revision: Revision,
    circuit: String,
    runtime: Option<PathBuf>,
    measured: bool,
    data: Value,
}

impl Native {
    /// Terminals, bit connections, wire ownership and width diagnostics.
    /// This does not require rendering. Use layout for measured text bounds.
    pub async fn electrical(&mut self, revision: &Revision, circuit: &str) -> Result<&Value> {
        self.sheet_facts(revision, circuit, false).await
    }

    /// Include the body and label geometry needed to choose a wire route.
    pub async fn layout(&mut self, revision: &Revision, circuit: &str) -> Result<&Value> {
        self.sheet_facts(revision, circuit, true).await
    }

    async fn sheet_facts(
        &mut self,
        revision: &Revision,
        circuit: &str,
        measure: bool,
    ) -> Result<&Value> {
        let facts = self.facts();
        let (runtime, missing_reader) =
            match facts.runtime_for_version(revision.source_version().as_deref()) {
                Ok((path, _)) => (Some(path), None),
                Err(help) => (None, (!facts.prefer_builtin()).then_some(help)),
            };
        // External libraries can change independently of the document.
        // Always go through request's dependency checks for them.
        let hit = self.observation.as_ref().is_some_and(|cached| {
            cached.circuit == circuit
                && (!measure || cached.measured)
                && cached.runtime == runtime
                && cached.revision.document() == revision.document()
                && cached.revision.directory() == revision.directory()
                && cached.revision.name() == revision.name()
                && revision.has_identity(&cached.revision.identity())
                && revision
                    .libraries()
                    .iter()
                    .all(|(_, desc)| desc.starts_with('#'))
        });
        if !hit {
            let data = if runtime.is_none() {
                Self::builtin_electrical(revision, circuit, missing_reader)?
            } else if measure {
                self.observe(revision, circuit).await?
            } else {
                // Earlier packaged bridges ignore mode and return a full observation.
                let bytes = self
                    .request(
                        revision,
                        xml(
                            "observe",
                            &[("circuit", circuit.into()), ("mode", "electrical".into())],
                            vec![],
                        ),
                    )
                    .await?;
                let _parse = timing::span("native.json");
                serde_json::from_slice(&bytes).map_err(|e| e.to_string())?
            };
            if data["focus"]["circuit"] != circuit {
                return Err("无法确认观察所在的电路".into());
            }
            self.observation = Some(Cached {
                revision: revision.clone(),
                circuit: circuit.into(),
                measured: measure || runtime.is_none(),
                runtime,
                data,
            });
        }
        Ok(&self.observation.as_ref().unwrap().data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use vibe_circuit_document::Document;

    fn sheet(label: &str) -> Revision {
        let bytes = format!(
            r##"<project source="2.16.1.4" version="1.0">
            <lib desc="#Wiring" name="0"/>
            <main name="main"/><circuit name="main">
            <comp lib="0" loc="(100,100)" name="Pin"><a name="label" val="{label}"/></comp>
            </circuit></project>"##
        );
        Document::from_bytes("example.circ".into(), None, bytes.into_bytes(), false)
            .unwrap()
            .snapshot()
    }

    #[tokio::test]
    #[ignore = "starts JVMs"]
    async fn sheet_facts_upgrade_reuse_and_expire_at_file_boundaries() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let state = tempfile::tempdir().unwrap();
        let fresh = || Native::new(root.clone(), state.path().into(), None);
        let mut native = fresh();
        let a = sheet("A");
        let facts = native.electrical(&a, "main").await.unwrap();
        let pin = &facts["focus"]["components"][0];
        assert!(pin.get("visualBounds").is_none());
        let ends = pin["ends"].clone();
        assert_eq!(ends.as_array().unwrap().len(), 1);
        // A cache hit must not even reparse the worker's JSON.
        let ptr = &facts["focus"] as *const Value;
        assert!(std::ptr::eq(
            ptr,
            &native.electrical(&a, "main").await.unwrap()["focus"]
        ));
        let view = native.layout(&a, "main").await.unwrap();
        let measured = &view["focus"]["components"][0];
        assert_eq!(measured["ends"], ends);
        assert!(measured["labelBounds"]["width"].as_i64().unwrap() > 0);
        assert!(std::ptr::eq(
            &view["focus"] as *const Value,
            &native.electrical(&a, "main").await.unwrap()["focus"]
        ));
        let b = sheet("Another");
        let fresh_pin = &native.electrical(&b, "main").await.unwrap()["focus"]["components"][0];
        assert!(fresh_pin.get("visualBounds").is_none());
        let pid = native.worker.as_ref().unwrap().child.id().unwrap();
        let idle = native.release_worker().await.unwrap();
        let mut next = fresh().with_idle_worker(Some(idle));
        assert!(next.observation.is_none());
        let full = next.layout(&a, "main").await.unwrap();
        assert_eq!(full["focus"]["components"][0]["ends"], ends);
        assert_eq!(next.worker.as_ref().unwrap().child.id(), Some(pid));
        next.shutdown().await;
    }
}
