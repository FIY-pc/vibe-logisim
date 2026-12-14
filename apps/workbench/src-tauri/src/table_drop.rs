//! The text editor can consume a single recent native file drop. A path
//! supplied by the webview alone never grants access to a file.
use std::{
    fs::{self, File},
    io::Read,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{DragDropEvent, Manager, Window, WindowEvent, ipc::Response};

const EXPIRED: &str = "请把文件重新拖入文本框。";
const UNREADABLE: &str = "无法读取文件，请确认文件可用后重试。";

#[derive(Default)]
pub struct TableDrop(Mutex<Option<(PathBuf, Instant)>>);

impl TableDrop {
    fn record(&self, paths: &[PathBuf]) {
        if let Ok(mut recent) = self.0.lock() {
            *recent = match paths {
                [path] => Some((path.clone(), Instant::now())),
                _ => None,
            };
        }
    }

    fn claim(&self, requested: &str) -> Result<PathBuf, String> {
        let mut recent = self.0.lock().map_err(|_| EXPIRED)?;
        let (path, time) = recent.as_ref().ok_or(EXPIRED)?;
        if path.to_str() != Some(requested) || time.elapsed() > Duration::from_secs(20) {
            return Err(EXPIRED.into());
        }
        Ok(recent.take().ok_or(EXPIRED)?.0)
    }
}

pub fn record(window: &Window, event: &WindowEvent) {
    if window.label() == "main"
        && let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event
    {
        window.state::<TableDrop>().record(paths);
    }
}

fn read(path: PathBuf) -> Result<Vec<u8>, String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let (limit, too_large) = match ext.to_ascii_lowercase().as_str() {
        "csv" => (256 * 1024, "CSV 文件过大，请只复制真值表区域。"),
        "xlsx" | "xls" => (8 * 1024 * 1024, "Excel 文件超过 8 MB，请只复制真值表区域。"),
        _ => return Err("请拖入 CSV、XLSX 或 XLS 文件。".into()),
    };
    let meta = fs::symlink_metadata(&path).map_err(|_| UNREADABLE)?;
    if !meta.is_file() {
        return Err("请拖入普通文件。".into());
    }
    if meta.len() > limit {
        return Err(too_large.into());
    }
    let file = File::open(path).map_err(|_| UNREADABLE)?;
    let mut data = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| UNREADABLE)?;
    if data.len() as u64 > limit {
        return Err(too_large.into());
    }
    Ok(data)
}

#[tauri::command]
pub async fn read_table_drop(
    recent: tauri::State<'_, TableDrop>,
    path: String,
) -> Result<Response, String> {
    let path = recent.claim(&path)?;
    tauri::async_runtime::spawn_blocking(move || read(path).map(Response::new))
        .await
        .map_err(|_| UNREADABLE.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_single_drop_can_be_consumed_once() {
        let recent = TableDrop::default();
        let file = PathBuf::from("表 格.csv");
        assert!(recent.claim("表 格.csv").is_err());
        recent.record(std::slice::from_ref(&file));
        assert!(recent.claim("other.csv").is_err());
        assert_eq!(recent.claim("表 格.csv").unwrap(), file);
        assert!(recent.claim("表 格.csv").is_err());
        recent.record(std::slice::from_ref(&file));
        recent.record(&[file.clone(), file.clone()]);
        assert!(recent.claim("表 格.csv").is_err());
        recent
            .0
            .lock()
            .unwrap()
            .replace((file, Instant::now() - Duration::from_secs(30)));
        assert!(recent.claim("表 格.csv").is_err());
    }
}
