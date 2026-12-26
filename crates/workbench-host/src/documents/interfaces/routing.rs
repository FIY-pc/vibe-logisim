//! The editor and programmable edits use the same native geometry and router.
pub use vibe_logisim_runtime::routing::*;

pub fn assert_isolated(
    scene: &Scene,
    terminals: &std::collections::BTreeSet<Terminal>,
) -> crate::Result<()> {
    Ok(vibe_logisim_runtime::routing::assert_isolated(
        scene, terminals,
    )?)
}
