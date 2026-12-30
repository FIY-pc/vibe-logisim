//! A manifest can suggest a class, but is never authorization to run it.
//! Keep the inspection phase independent of the Java runtime.
use super::{Document, Edit, LibraryConsent, LoadResult, Native, check_catalog};
use crate::package::read_library;
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read},
    path::Path,
};
use vibe_circuit_document::{digest, library_file_path};

struct Selected {
    path: String,
    sha256: String,
    class: Option<String>,
}

// A manifest's main section precedes its first blank line. Continuations
// start with one space and can even split a UTF-8 codepoint.
fn entry_class(bytes: &[u8]) -> Option<String> {
    let mut lines = Vec::<Vec<u8>>::new();
    for raw in bytes.split(|b| *b == b'\n') {
        let line = raw.strip_suffix(b"\r").unwrap_or(raw);
        if line.is_empty() {
            break;
        }
        if let Some(rest) = line.strip_prefix(b" ") {
            lines.last_mut()?.extend_from_slice(rest);
        } else {
            lines.push(line.to_vec());
        }
    }
    lines.iter().find_map(|line| {
        let (key, value) = std::str::from_utf8(line).ok()?.split_once(':')?;
        let value = value.trim();
        (key.eq_ignore_ascii_case("Library-Class") && !value.is_empty()).then(|| value.to_owned())
    })
}

fn inspect(doc: &Document, source: &str) -> Result<Selected, String> {
    let base = doc
        .path
        .as_deref()
        .and_then(Path::parent)
        .ok_or("请先保存当前电路，再添加元件库")?;
    let file = base
        .join(source)
        .canonicalize()
        .map_err(|_| "找不到 JAR 文件")?;
    if !file
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jar"))
        || !file.is_file()
    {
        return Err("请选择 .jar 元件库文件".into());
    }
    if doc.library_descriptors().iter().any(|descriptor| {
        descriptor
            .strip_prefix("jar#")
            .and_then(|s| s.split_once('#'))
            .is_some_and(|(other, _)| {
                library_file_path(base, other)
                    .canonicalize()
                    .is_ok_and(|p| p == file)
            })
    }) {
        return Err("此 JAR 已添加到当前文件".into());
    }
    let bytes = read_library(&file)?;
    let sha256 = digest(&bytes);
    let mut jar = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "无法读取 JAR 文件")?;
    let class = match jar.by_name("META-INF/MANIFEST.MF") {
        Ok(manifest) => {
            let mut data = Vec::new();
            manifest
                .take(1_048_577)
                .read_to_end(&mut data)
                .map_err(|_| "无法读取 JAR 清单")?;
            if data.len() > 1_048_576 {
                return Err("JAR 清单超过 1 MiB".into());
            }
            entry_class(&data)
        }
        Err(zip::result::ZipError::FileNotFound) => None,
        Err(_) => return Err("无法读取 JAR 清单".into()),
    };
    let path = file
        .strip_prefix(base)
        .unwrap_or(&file)
        .to_str()
        .ok_or("无法读取库路径")?
        .to_owned();
    Ok(Selected {
        path,
        class,
        sha256,
    })
}

pub fn jar_info(doc: &Document, path: &str) -> LoadResult<Value> {
    if Path::new(path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("circ"))
    {
        let path = super::circuit_file(doc, path.to_owned())?;
        let preview = doc.preview(
            &doc.revision(),
            &doc.view()?.main,
            Edit::AddCircuitLibrary { path, sha256: None },
        )?;
        let binding = crate::dependencies(&preview)?;
        return Ok(json!({"sha256": super::circuit_approval(doc,&binding)?, "class":null}));
    }
    let selected = inspect(doc, path)?;
    Ok(json!({"sha256":selected.sha256,"class":selected.class}))
}

/// Desktop passes the exact digest shown for approval. The standalone
/// file SDK requires an explicit trust option on this call instead.
pub async fn jar_library(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    path: &str,
    class: Option<&str>,
    consent: LibraryConsent<'_>,
) -> LoadResult<Edit> {
    let selected = inspect(doc, path)?;
    if matches!(&consent, LibraryConsent::Desktop(hash) if *hash != Some(selected.sha256.as_str()))
    {
        return Err("JAR 文件已改变，请重新选择并确认来源".into());
    }
    let class = class
        .or(selected.class.as_deref())
        .ok_or("请指定元件库的入口类")?
        .to_owned();
    let descriptor = format!("jar#{}#{class}", selected.path);
    let edit = Edit::AddJarLibrary {
        path: selected.path,
        class,
        sha256: selected.sha256,
    };
    check_catalog(native, doc, circuit, edit, &descriptor, consent).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accept_the_main_library_class_and_unfold_continuations() {
        assert_eq!(
            entry_class(b"Manifest-Version: 1.0\r\nlibrary-class: demo.Fol\r\n ded\r\n\r\n")
                .as_deref(),
            Some("demo.Folded")
        );
        assert_eq!(
            entry_class(b"Main-Class: demo.Program\n\nName: demo.class\nLibrary-Class: Wrong\n"),
            None
        );
    }
    fn write_jar(path: &Path, entry: &str) {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        zip.start_file(
            "META-INF/MANIFEST.MF",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        write!(zip, "Library-Class: {entry}\r\n\r\n").unwrap();
        zip.finish().unwrap();
    }

    #[tokio::test]
    async fn stale_approvals_stop_direct_and_transitive_imports_before_java() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut native = Native::new(root.to_owned(), root.join("state"), None);
        let main = root.join("main.circ");
        let xml = r#"<project><main name="top"/><circuit name="top"/></project>"#;
        std::fs::write(&main, xml).unwrap();
        let doc = Document::open(&main).unwrap();
        let path = root.join("demo.jar");
        write_jar(&path, "demo.First");
        let first = jar_info(&doc, "demo.jar").unwrap();
        assert_eq!(first["class"], "demo.First");
        let circ = root.join("nested.circ");
        std::fs::write(&circ, xml).unwrap();
        assert!(jar_info(&doc, "nested.circ").unwrap()["sha256"].is_null());
        std::fs::write(
            &circ,
            xml.replace(
                "<main",
                r#"<lib name="1" desc="jar#demo.jar#demo.First"/><main"#,
            ),
        )
        .unwrap();
        let nested = jar_info(&doc, "nested.circ").unwrap();
        assert!(nested["sha256"].is_string());
        write_jar(&path, "demo.Next");
        let err = jar_library(
            &mut native,
            &doc,
            "top",
            "demo.jar",
            None,
            LibraryConsent::Desktop(first["sha256"].as_str()),
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("已改变"), "{err}");
        for approval in [None, nested["sha256"].as_str()] {
            let err = super::super::circuit_library(
                &mut native,
                &doc,
                "top",
                "nested.circ".into(),
                LibraryConsent::Desktop(approval),
            )
            .await
            .unwrap_err();
            assert!(err.to_string().contains("重新选择"), "{err}");
        }
        assert_eq!(doc.bytes(), xml.as_bytes());
        assert!(!root.join("state").exists());
    }
}
