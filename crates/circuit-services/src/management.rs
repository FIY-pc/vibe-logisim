//! Definition and library changes are document edits. Resolve missing builtins
//! on a temporary document so even a failed batch leaves the draft untouched.
use super::{Document, Edit, Native, Result, draft, edit, err, invalid, text};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use vibe_circuit_document::BuiltinLibrary;
use vibe_logisim_runtime::LibrarySnapshot;
mod jar;

type Bindings = HashMap<Vec<String>, LibrarySnapshot>;
type LoadResult<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub enum LibraryConsent<'a> {
    Desktop(Option<&'a str>),
    File(&'a Bindings),
}

pub use jar::{jar_info, jar_library};

/// Select a real, usable palette entry, including for explicitly linked files.
pub fn usable_group<'a>(palette: &'a Value, id: &str) -> Option<&'a Value> {
    palette["children"].as_array()?.iter().find(|group| {
        group["attributes"]["id"] == id
            && group["children"].as_array().is_some_and(|tools| {
                tools
                    .iter()
                    .any(|tool| tool["attributes"]["disabled"].is_null())
            })
    })
}

fn circuit_file(doc: &Document, path: String) -> LoadResult<String> {
    let source = doc
        .path
        .as_deref()
        .ok_or("请先保存当前电路，再添加外部库")?;
    let base = source.parent().ok_or("无法确定电路目录")?;
    let file = PathBuf::from(path);
    let file = if file.is_absolute() {
        file
    } else {
        base.join(file)
    }
    .canonicalize()?;
    let meta = file.metadata()?;
    if !meta.is_file()
        || meta.len() > 32 * 1024 * 1024
        || !file
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("circ"))
    {
        return Err("请选择不超过 32 MB 的 .circ 电路库".into());
    }
    if file == source
        || doc.library_descriptors().iter().any(|desc| {
            desc.strip_prefix("file#").is_some_and(|path| {
                vibe_circuit_document::library_file_path(base, path)
                    .canonicalize()
                    .ok()
                    .as_ref()
                    == Some(&file)
            })
        })
    {
        return Err("不能添加当前电路或已经存在的元件库".into());
    }
    let nested = vibe_logisim_runtime::library_dependencies(&file)?;
    if nested
        .keys()
        .any(|path| path.canonicalize().is_ok_and(|p| p == source || p == file))
    {
        return Err("电路库不能循环引用".into());
    }
    let path = file
        .strip_prefix(base)
        .unwrap_or(&file)
        .to_str()
        .ok_or("无法读取库路径")?
        .to_owned();
    Ok(path)
}

pub async fn circuit_library(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    path: String,
    consent: LibraryConsent<'_>,
) -> LoadResult<Edit> {
    let path = circuit_file(doc, path)?;
    let descriptor = format!("file#{path}");
    check_catalog(
        native,
        doc,
        circuit,
        Edit::AddCircuitLibrary { path, sha256: None },
        &descriptor,
        consent,
    )
    .await
}

async fn check_catalog(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    edit: Edit,
    descriptor: &str,
    consent: LibraryConsent<'_>,
) -> LoadResult<Edit> {
    let mut preview = doc.preview(&doc.revision(), circuit, edit.clone())?;
    preview.id = format!("{}:palette:file", doc.id);
    let added = preview
        .view()?
        .libraries
        .into_iter()
        .find(|lib| lib.descriptor == descriptor)
        .ok_or("无法确认元件库")?;
    let binding = super::dependencies(&preview)?;
    // Reject stale approvals and previously bound files before asking Java
    // for a palette. Loading a palette can already instantiate third-party code.
    match consent {
        LibraryConsent::File(bindings) => {
            if bindings
                .get(&key(&preview))
                .is_some_and(|known| known != &binding)
            {
                return Err("外部库已改变，请重新打开工程或为新库使用不同文件名".into());
            }
        }
        LibraryConsent::Desktop(expected) => match &edit {
            Edit::AddJarLibrary { sha256, .. } => {
                if expected != Some(sha256) || !binding.jar_digests().contains(sha256) {
                    return Err("JAR 文件已改变，请重新选择并确认来源".into());
                }
            }
            _ => {
                if circuit_approval(doc, &binding)?.as_deref() != expected {
                    return Err("电路库引用了 JAR 或内容已改变，请重新选择并确认来源".into());
                }
            }
        },
    }
    let palette = native.catalog(&preview.snapshot(), circuit).await?;
    if usable_group(&palette, &added.id).is_none() {
        return Err("没有可放置的元件，请检查元件库和依赖".into());
    }

    if binding != super::dependencies(&preview)? {
        return Err("加载期间电路库发生变化".into());
    }
    Ok(edit)
}

// No confirmation for an ordinary circuit library. Bind the entire
// dependency graph when a circuit would load additional Java code.
fn circuit_approval(doc: &Document, binding: &LibrarySnapshot) -> LoadResult<Option<String>> {
    if binding.jar_digests().is_empty() {
        return Ok(None);
    }
    let current = super::dependencies(doc)?;
    Ok(binding
        .jar_digests()
        .iter()
        .any(|jar| !current.jar_digests().contains(jar))
        .then(|| binding.fingerprint()))
}

fn builtin(native: &Native, desc: &str) -> Result<BuiltinLibrary> {
    let sdk = native.facts().is_sdk();
    let name = desc.strip_prefix('#').ok_or_else(|| {
        invalid(if sdk {
            "Use a built-in library descriptor starting with '#'."
        } else {
            "请指定内置库描述符"
        })
    })?;
    serde_json::from_value(json!(name)).map_err(|_| {
        invalid(if sdk {
            format!("Unknown built-in library {desc:?}. Check the spelling and capitalization.")
        } else {
            format!("无法识别内置库 {desc}")
        })
    })
}

pub(super) fn key(doc: &Document) -> Vec<String> {
    doc.library_descriptors()
        .into_iter()
        .filter(|d| !d.starts_with('#'))
        .collect()
}

fn needs_library(edit: &Value) -> bool {
    edit["kind"] == "place" && edit["builtin"].is_string()
}

pub(super) async fn stage(
    native: &mut Native,
    doc: &Document,
    op: &str,
    req: &Value,
    bindings: Option<&Bindings>,
) -> Result<(Document, Value)> {
    let circuit = text(req, "circuit")?;
    let item = &req["edit"];
    if op == "edit" {
        let command = match item["kind"].as_str() {
            Some("renameCircuit") => {
                let name = text(item, "name")?;
                if name.trim() != name || name.chars().any(char::is_control) {
                    return Err(invalid("电路名不能含首尾空格或控制字符"));
                }
                if doc
                    .view()?
                    .circuits
                    .iter()
                    .flat_map(|c| &c.components)
                    .any(|p| p.library.is_none() && p.name == name)
                {
                    return Err(err("REFERENCE", "此电路名称已有引用"));
                }
                Some(Edit::RenameCircuit { name: name.into() })
            }
            Some("deleteCircuit") => Some(Edit::DeleteCircuit),
            Some("setMain") => Some(Edit::SetMain),
            Some("addLibrary") => Some(Edit::AddLibrary {
                library: builtin(native, text(item, "library")?)?,
            }),
            Some("addJarLibrary") => {
                if item["trustLibrary"] != true {
                    return Err(err("LIBRARIES", "JAR 可能执行本机代码，请先确认来源可信"));
                }
                Some(
                    jar_library(
                        native,
                        doc,
                        circuit,
                        text(item, "path")?,
                        item.get("class")
                            .filter(|v| !v.is_null())
                            .map(|_| text(item, "class"))
                            .transpose()?,
                        LibraryConsent::File(bindings.ok_or_else(super::host_owned)?),
                    )
                    .await
                    .map_err(|e| err("LIBRARIES", e))?,
                )
            }
            Some("addCircuitLibrary") => {
                if item["trustLibraries"] != true {
                    return Err(err("LIBRARIES", "请先核实外部电路库和依赖来源"));
                }
                Some(
                    circuit_library(
                        native,
                        doc,
                        circuit,
                        text(item, "path")?.to_string(),
                        LibraryConsent::File(bindings.ok_or_else(super::host_owned)?),
                    )
                    .await
                    .map_err(|e| err("LIBRARIES", e))?,
                )
            }
            _ => None,
        };
        if let Some(command) = command {
            let candidate = doc.preview(text(req, "revision")?, circuit, command.clone())?;
            if let Edit::AddLibrary { library } = command {
                let id = candidate
                    .builtin_id(library)?
                    .ok_or_else(|| invalid("无法添加内置库"))?;
                let palette = native
                    .catalog(&candidate.snapshot(), circuit)
                    .await
                    .map_err(invalid)?;
                if usable_group(&palette, &id).is_none() {
                    return Err(invalid(format!(
                        "当前运行时无法提供 {}",
                        library.descriptor()
                    )));
                }
            }
            let result = draft::change(doc, &candidate)?;
            return Ok((candidate, result));
        }
    }
    let path = match op {
        "draw" => "/edits",
        "edit" if item["kind"] == "batch" => "/edit/edits",
        "edit" | "insertBefore" => "/edit",
        _ => return edit::stage(native, doc, op, req).await,
    };
    let items = req.pointer(path).ok_or_else(|| invalid("缺少放置内容"))?;
    if !needs_library(items)
        && !items
            .as_array()
            .is_some_and(|items| items.iter().any(needs_library))
    {
        return edit::stage(native, doc, op, req).await;
    }
    let mut req = req.clone();
    let mut candidate = doc.clone();
    let items = req.pointer_mut(path).unwrap();
    let items = match items {
        Value::Array(items) => items.as_mut_slice(),
        other => std::slice::from_mut(other),
    };
    for item in items.iter_mut().filter(|v| needs_library(v)) {
        let library = builtin(native, text(item, "builtin")?)?;
        if candidate.builtin_id(library)?.is_none() {
            candidate =
                candidate.preview(&candidate.revision(), circuit, Edit::AddLibrary { library })?;
        }
        let id = candidate
            .builtin_id(library)?
            .ok_or_else(|| invalid("无法添加内置库"))?;
        item["library"] = json!(id);
        item.as_object_mut().unwrap().remove("builtin");
    }
    req["revision"] = json!(candidate.revision());
    let (preview, mut result) = edit::stage(native, &candidate, op, &req).await?;
    result["base"] = json!(doc.revision());
    Ok((preview, result))
}
