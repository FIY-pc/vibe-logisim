//! A session can acquire independent roots long after launch. Never
//! answer a request for a changed sheet from a stale loaded definition.
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::Revision;

#[derive(Default)]
pub(super) struct Roots {
    loaded: Option<Revision>,
    claimed: BTreeSet<String>,
    opening: BTreeMap<String, usize>,
    stale: BTreeSet<String>,
}

impl Roots {
    pub fn launch(source: &Revision, root: &str) -> Self {
        Self {
            loaded: Some(source.clone()),
            claimed: BTreeSet::from([root.to_owned()]),
            opening: BTreeMap::new(),
            stale: BTreeSet::new(),
        }
    }

    pub fn original(&self, name: &str) -> Option<&Revision> {
        self.loaded.as_ref().filter(|_| !self.stale(name))
    }

    pub fn stale(&self, name: &str) -> bool {
        self.stale.contains(name)
    }

    pub fn claim_running(&mut self, name: &str) {
        self.claimed.insert(name.to_owned());
    }

    /// An edit cannot race the initial load. Two panes may request the
    /// same independent root before either receives its answer.
    pub fn reserve(&mut self, name: &str) {
        if !self.claimed.contains(name) {
            *self.opening.entry(name.to_owned()).or_default() += 1;
        }
    }

    /// A successful open owns state even with both panes closed. A rejected
    /// root has no state. Its next edit must not interrupt the launch clock.
    pub fn finish(&mut self, name: &str, accepted: bool) {
        let Some(count) = self.opening.get_mut(name) else {
            return;
        };
        *count -= 1;
        if accepted || *count == 0 {
            self.opening.remove(name);
        }
        if accepted {
            self.claimed.insert(name.to_owned());
        }
    }

    pub fn allows(&self, affected: &BTreeSet<String>) -> bool {
        self.claimed.is_disjoint(affected)
            && self.opening.keys().all(|name| !affected.contains(name))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_panes_can_race_to_open_a_root_without_poisoning_a_rejected_sheet() {
        let mut roots = Roots::default();
        let changed = BTreeSet::from(["other".to_owned()]);
        roots.reserve("other");
        roots.reserve("other");
        roots.finish("other", false);
        assert!(!roots.allows(&changed));
        roots.finish("other", false);
        assert!(roots.allows(&changed));
        roots.reserve("other");
        roots.reserve("other");
        roots.finish("other", true);
        roots.finish("other", false);
        assert!(!roots.allows(&changed));
    }
}
