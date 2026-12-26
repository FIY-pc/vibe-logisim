use std::{fs::OpenOptions, io::Write, path::Path};
use tauri_plugin_dialog::DialogExt;

// Only the user chooses a destination. A connected program cannot supply a
// path, overwrite the original project, or initiate a write through its API.
#[tauri::command]
pub async fn save_cases(window: tauri::Window, input: String) -> Result<bool, &'static str> {
    if window.label() != "main" {
        return Err("请在工作台主窗口操作。");
    }
    vibe_workbench_host::validate_test_file(&input)?;
    let chosen = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("导出用例")
        .set_file_name("cases.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file();
    let Some(file) = chosen else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "请选择本机文件。")?;
    save(&path, &input)?;
    Ok(true)
}

fn save(path: &Path, input: &str) -> Result<(), &'static str> {
    let mut path = path.to_owned();
    if path.extension().is_none() {
        path.set_extension("json");
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err("请使用 .json 扩展名。");
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => "文件已存在，请换一个名称。",
            _ => "无法创建用例文件，请检查保存位置。",
        })?;
    file.write_all(input.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "写入中断，用例文件可能不完整。")
}
