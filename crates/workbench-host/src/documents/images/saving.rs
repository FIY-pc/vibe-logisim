//! Keep host imports attached to the document through save and undo.
use super::{Document, Host, Result, images};
use std::path::Path;

pub(crate) struct Publication(images::Publication);

impl Publication {
    pub(crate) fn commit(self, host: &Host, id: &str) {
        let mut imports = host.display_images.lock().unwrap();
        if let Some(pending) = imports.documents.get_mut(id) {
            self.0.commit(&mut pending.0);
        } else {
            self.0.commit(&mut images::Imports::new());
        }
    }
}
impl Host {
    pub(crate) fn prepare_images(
        &self,
        doc: &Document,
        revision: &str,
        destination: Option<&Path>,
    ) -> Result<Publication> {
        doc.check(revision)?;
        let pending = self.pending_images(&doc.id);
        Ok(Publication(images::Publication::prepare(
            doc,
            destination,
            &pending.0,
        )?))
    }
}
