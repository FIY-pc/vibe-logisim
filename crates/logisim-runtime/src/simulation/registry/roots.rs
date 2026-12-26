//! A session can acquire independent roots long after launch. Never
//! answer a request for a changed sheet from a stale loaded definition.
use std::collections::BTreeSet;
use vibe_circuit_document::Revision;

#[derive(Default)]
pub(super) struct Roots {
    loaded: Option<Revision>,
    claimed: BTreeSet<String>,
    stale: BTreeSet<String>,
}

impl Roots {
    pub fn launch(source: &Revision, root: &str) -> Self {
        Self {
            loaded: Some(source.clone()),
            claimed: BTreeSet::from([root.to_owned()]),
            stale: BTreeSet::new(),
        }
    }

    pub fn original(&self, name: &str) -> Option<&Revision> {
        self.loaded.as_ref().filter(|_| !self.stale(name))
    }

    pub fn stale(&self, name: &str) -> bool {
        self.stale.contains(name)
    }

    /// Reserve before queueing a view command. The engine may keep its
    /// state even after the user closes the pane.
    pub fn claim(&mut self, name: &str) {
        self.claimed.insert(name.to_owned());
    }

    pub fn allows(&self, affected: &BTreeSet<String>) -> bool {
        self.claimed.is_disjoint(affected)
    }

    pub fn advance(&mut self, affected: BTreeSet<String>, next: &Revision) {
        if affected.is_empty() {
            return;
        }
        // If an undo restored an unused sheet to the loaded definition,
        // opening it can keep the run as well. Never apply this exception
        // to a claimed root, where a past edit could have changed state.
        let recheck = !self.stale.is_empty();
        self.stale.extend(affected);
        if recheck && let Some(start) = &self.loaded {
            if start.revision() == next.revision() {
                self.stale.clear();
            } else if let Some(changes) = start.affected_roots(next) {
                self.stale.retain(|name| changes.contains(name));
            }
        }
    }
}
