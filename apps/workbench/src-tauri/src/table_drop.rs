//! Either editor can consume a single recent native file drop. A path
//! supplied by the webview alone never grants access to a file.
use std::{
    fs::{self, File},
    io::Read,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{DragDropEvent, Manager, Window, WindowEvent, ipc::Response};
use tauri_plugin_dialog::DialogExt;
use vibe_workbench_host::MAX_DISPLAY_IMAGE_BYTES;

const EXPIRED: &str = "请把文件重新拖入文本框。";
const UNREADABLE: &str = "无法读取文件，请确认文件可用后重试。";

#[derive(Default)]
pub struct TableDrop(Mutex<Option<(Vec<PathBuf>, Instant)>>);

impl TableDrop {
    fn record(&self, paths: &[PathBuf]) {
        if let Ok(mut recent) = self.0.lock() {
            *recent = Some((paths.to_vec(), Instant::now()));
        }
    }

    fn claim(&self, requested: &str) -> Result<PathBuf, String> {
        let mut recent = self.0.lock().map_err(|_| EXPIRED)?;
        let (paths, time) = recent.as_ref().ok_or(EXPIRED)?;
        let [path] = paths.as_slice() else {
            return Err(EXPIRED.into());
        };
        if path.to_str() != Some(requested) || time.elapsed() > Duration::from_secs(20) {
            return Err(EXPIRED.into());
        }
        Ok(recent.take().ok_or(EXPIRED)?.0.remove(0))
    }

    fn chat_file(&self, requested: &str) -> Result<PathBuf, String> {
        let mut recent = self.0.lock().map_err(|_| EXPIRED)?;
        let (paths, time) = recent.as_mut().ok_or(EXPIRED)?;
        if time.elapsed() > Duration::from_secs(20) {
            return Err(EXPIRED.into());
        }
        let i = paths
            .iter()
            .position(|p| p.to_str() == Some(requested))
            .ok_or(EXPIRED)?;
        Ok(paths.remove(i))
    }
}

pub fn record(window: &Window, event: &WindowEvent) {
    if window.label() == "main"
        && let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event
    {
        window.state::<TableDrop>().record(paths);
    }
}

fn read(path: PathBuf, limit: u64, too_large: &str) -> Result<Response, String> {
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
    Ok(Response::new(data))
}

fn extension(path: &std::path::Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn read_display(path: PathBuf) -> Result<Response, String> {
    match extension(&path).as_str() {
        "png" | "jpg" | "jpeg" | "webp" => read(
            path,
            MAX_DISPLAY_IMAGE_BYTES as u64,
            "自定义面板图片不能超过 16 MiB。",
        ),
        _ => Err("请拖入 PNG、JPEG 或 WebP 图片。".into()),
    }
}

#[tauri::command]
pub async fn read_display_drop(
    recent: tauri::State<'_, TableDrop>,
    path: String,
) -> Result<Response, String> {
    let path = recent.claim(&path).map_err(|_| "请把图片重新拖入画面。")?;
    tauri::async_runtime::spawn_blocking(move || read_display(path))
        .await
        .map_err(|_| UNREADABLE.to_string())?
}

#[tauri::command]
pub async fn read_table_drop(
    recent: tauri::State<'_, TableDrop>,
    path: String,
) -> Result<Response, String> {
    let path = recent.claim(&path)?;
    let (limit, too_large) = match extension(&path).as_str() {
        "csv" => (256 * 1024, "CSV 文件过大，请只复制真值表区域。"),
        "xlsx" | "xls" => (8 * 1024 * 1024, "Excel 文件超过 8 MB，请只复制真值表区域。"),
        _ => return Err("请拖入 CSV、XLSX 或 XLS 文件。".into()),
    };
    tauri::async_runtime::spawn_blocking(move || read(path, limit, too_large))
        .await
        .map_err(|_| UNREADABLE.to_string())?
}

/// A DOM File has no usable path. Let the native picker establish the same
/// short-lived, single-use selection as a native drop, including for text.
#[tauri::command]
pub async fn pick_chat_files(
    window: Window,
    recent: tauri::State<'_, TableDrop>,
) -> Result<Vec<PathBuf>, String> {
    let paths = tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_files()
    })
    .await
    .map_err(|_| UNREADABLE)?
    .unwrap_or_default()
    .into_iter()
    .map(|file| file.into_path().map_err(|_| UNREADABLE))
    .collect::<Result<Vec<_>, _>>()?;
    if !paths.is_empty() {
        recent.record(&paths);
    }
    Ok(paths)
}

fn regular_path(path: PathBuf) -> Result<PathBuf, String> {
    if !path.is_absolute()
        || !fs::symlink_metadata(&path)
            .map_err(|_| UNREADABLE)?
            .is_file()
    {
        return Err("请选择普通文件。".into());
    }
    Ok(path)
}

/// Only quote the location of a user-selected file, regardless of file size.
#[tauri::command]
pub async fn chat_file_path(
    recent: tauri::State<'_, TableDrop>,
    path: String,
) -> Result<PathBuf, String> {
    let path = recent.chat_file(&path).map_err(|_| "请重新选择文件。")?;
    tauri::async_runtime::spawn_blocking(move || regular_path(path))
        .await
        .map_err(|_| UNREADABLE.to_string())?
}

/// A native drop on a message is temporary. Never import it into the project.
#[tauri::command]
pub async fn read_chat_material(
    recent: tauri::State<'_, TableDrop>,
    path: String,
) -> Result<Response, String> {
    let path = recent
        .chat_file(&path)
        .map_err(|_| "请把文件重新拖入对话。")?;
    tauri::async_runtime::spawn_blocking(move || {
        read(path, 8 * 1024 * 1024, "附件超过 8 MB，请只引用需要的部分。")
    })
    .await
    .map_err(|_| UNREADABLE.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_drop_only_reads_bounded_picture_files() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let image = dir.join("画面.JPEG");
        let other = dir.join("project.circ");
        fs::write(&image, b"image bytes").unwrap();
        fs::write(&other, b"circuit").unwrap();
        assert!(read_display(image.clone()).is_ok());
        assert!(read_display(other).is_err());
        File::create(&image)
            .unwrap()
            .set_len(MAX_DISPLAY_IMAGE_BYTES as u64 + 1)
            .unwrap();
        assert!(read_display(image).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn path_only_attachments_do_not_require_a_bounded_read() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let file = dir.join("课件 slides.PPTX");
        File::create(&file)
            .unwrap()
            .set_len(25 * 1024 * 1024)
            .unwrap();
        let recent = TableDrop::default();
        recent.record(std::slice::from_ref(&file));
        let selected = recent.chat_file(file.to_str().unwrap()).unwrap();
        assert_eq!(regular_path(selected).unwrap(), file);
        assert!(recent.chat_file(file.to_str().unwrap()).is_err());
        assert!(regular_path(dir.clone()).is_err());
        assert!(regular_path(dir.join("missing")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(file, dir.join("alias")).unwrap();
            assert!(regular_path(dir.join("alias")).is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn multiple_attachments_must_come_from_the_actual_drop() {
        let recent = TableDrop::default();
        recent.record(&["a".into(), "b".into()]);
        assert!(recent.chat_file("x").is_err());
        assert!(recent.chat_file("b").is_ok());
        assert!(recent.chat_file("b").is_err());
        assert!(recent.chat_file("a").is_ok());
    }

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
            .replace((vec![file], Instant::now() - Duration::from_secs(30)));
        assert!(recent.claim("表 格.csv").is_err());
    }
}
