//! The application itself: update feedback and session diagnostics.
pub(crate) mod auto_save;
pub(crate) mod diagnostics;
pub(crate) mod exports;
pub(crate) mod feedback;

use crate::Result;
use serde::Serialize;
use std::path::Path;

pub(crate) fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let parent = path.parent().ok_or("保存目录不可用")?;
    std::fs::create_dir_all(parent).map_err(|_| "无法创建设置目录")?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法写入设置")?;
    serde_json::to_writer_pretty(&mut file, value).map_err(|_| "无法写入设置")?;
    file.as_file().sync_all().map_err(|_| "无法写入设置")?;
    file.persist(path).map_err(|_| "无法保存设置")?;
    Ok(())
}
