//! Rehearse delivery with the bytes just written, in a new directory. Only
//! paths in the frozen package may be materialized or followed. No Java
//! library is loaded by this pass, even if the author trusted it earlier.
use super::{Document, FILE_LIMIT, PACKAGE_LIMIT, Package, Result, digest, filename, images};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Cursor, Read},
    path::Path,
};

// The file SDK can have permission to write only beside the requested ZIP.
// Never infer a fallback from the source file, a ZIP member or the working directory.
pub(super) fn scratch(preferred: &Path, output: Option<&Path>) -> Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".vibe-verify-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(preferred).or_else(|_| {
        let parent = output.ok_or("无法创建工程包检查目录")?;
        builder.tempdir_in(parent).map_err(|e| {
            format!("Cannot create a temporary folder to verify the ZIP. Choose a writable output directory. {e}")
        })
    })
}

pub struct Archive {
    pub bytes: Vec<u8>,
    pub verification: Verification,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    /// Payload count, including sidecars and any standalone copy.
    pub files: usize,
    pub trial: Trial,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Trial {
    Completed,
    ExternalLibraries,
    Unavailable,
}

impl Package {
    pub(super) fn record(&self) -> Result<Vec<u8>> {
        let files = self
            .entries
            .iter()
            .map(|(name, data)| (name, digest(data)))
            .collect::<BTreeMap<_, _>>();
        let record = serde_json::to_vec_pretty(&json!({
            "schemaVersion":1,
            "sourceRevision":self.revision,
            "entry":self.main,
            "artifactSha256":files.get(&self.main).ok_or("工程包缺少主文件")?,
            "files":files,
            // Observations made in the editor still refer to its own revision.
            "evidence":{
                "revision":self.revision,
                "scope":"sourceRevision",
                "exportedContentVerified":false,
                "observationCount":0
            }
        }))
        .map_err(|_| "无法保存工程记录")?;
        if record.len() > FILE_LIMIT as usize
            || self
                .entries
                .values()
                .map(Vec::len)
                .sum::<usize>()
                .saturating_add(record.len())
                > PACKAGE_LIMIT
        {
            return Err("工程包超过大小限制".into());
        }
        Ok(record)
    }

    pub(super) fn contents<'a>(
        &'a self,
        record: &'a [u8],
    ) -> impl Iterator<Item = (&'a str, &'a [u8])> {
        // Keep the single runnable circuit easy to find after unpacking.
        let inventory = if self.main.contains('/') {
            "project-version.json"
        } else {
            "libraries/project-version.json"
        };
        self.entries
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .chain([(inventory, record)])
    }

    pub(super) fn verify(
        &self,
        bytes: &[u8],
        record: &[u8],
        tmp: tempfile::TempDir,
    ) -> Result<Verification> {
        let root = tmp.path();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "无法重新读取工程包")?;
        if zip.len() != self.entries.len() + 1 {
            return Err("工程包文件清单不一致".into());
        }
        for (index, (name, expected)) in self.contents(record).enumerate() {
            let mut member = zip.by_index(index).map_err(|_| "工程包条目无效")?;
            if member.name().map_err(|_| "工程包文件名无效")? != name
                || !member.is_file()
                || member.size() != expected.len() as u64
                || name
                    .split('/')
                    .any(|part| part.is_empty() || filename(part, "") != part)
            {
                return Err(format!("工程包文件名或大小不一致 · {name}"));
            }
            // Derive the destination from the producer's allowlist, never
            // from a ZIP entry or the original project's directory.
            let destination = root.join(name);
            unpack(&mut member, &destination, expected)
                .map_err(|_| format!("解压核对失败 · {name}"))?;
        }

        let mut trial = None;
        for name in self
            .entries
            .keys()
            .filter(|n| n.to_ascii_lowercase().ends_with(".circ"))
        {
            let file = root.join(name);
            let doc = Document::open(&file).map_err(|_| format!("解压后无法打开电路 · {name}"))?;
            let summary = doc.summary();
            if summary.main.is_empty() || !summary.circuits.contains(&summary.main) {
                return Err(format!("解压后找不到主电路 · {name}"));
            }
            let mut external = false;
            for descriptor in doc.library_descriptors() {
                if descriptor.starts_with('#') {
                    continue;
                }
                external = true;
                let path = if let Some(link) = descriptor.strip_prefix("file#") {
                    link
                } else if let Some((jar, class)) = descriptor
                    .strip_prefix("jar#")
                    .and_then(|s| s.split_once('#'))
                    && !class.is_empty()
                {
                    jar
                } else {
                    return Err(format!("组件库引用无效 · {name}"));
                };
                self.require_file(name, path)?;
            }
            for image in images::export_references(&doc)? {
                self.require_file(name, &image)?;
                images::read(Some(&file), &image)
                    .map_err(|_| format!("解压后无法读取图片 · {image}"))?;
            }
            if name == &self.main {
                trial = Some(if external {
                    Trial::ExternalLibraries
                } else if vibe_logisim_runtime::evaluation::trial_start(
                    doc.snapshot(),
                    summary.main,
                )
                .is_ok()
                {
                    Trial::Completed
                } else {
                    Trial::Unavailable
                });
            }
        }
        tmp.close()
            .map_err(|e| format!("Cannot remove the ZIP verification folder. {e}"))?;
        Ok(Verification {
            files: self.entries.len(),
            trial: trial.ok_or("工程包缺少入口电路")?,
        })
    }

    // Never fall back to a basename or a similarly cased path, even on a
    // case-insensitive filesystem. Each copy has to stand on its own.
    fn require_file(&self, entry: &str, path: &str) -> Result<()> {
        let directory = entry.rsplit_once('/').map_or("", |(parent, _)| parent);
        let (parent, leaf) = directory.rsplit_once('/').unwrap_or(("", directory));
        let (base, relative) = match (leaf, path.strip_prefix("../")) {
            ("libraries", Some(child)) => (parent, child),
            _ => (directory, path),
        };
        if relative
            .split('/')
            .any(|part| part.is_empty() || filename(part, "") != part)
        {
            return Err(format!("工程包引用超出所在目录 · {entry}"));
        }
        let target = if base.is_empty() {
            relative.to_owned()
        } else {
            format!("{base}/{relative}")
        };
        if !self.entries.contains_key(&target) {
            return Err(format!("解压后找不到引用文件 · {entry} · {path}"));
        }
        Ok(())
    }
}

fn unpack(reader: &mut impl Read, path: &Path, expected: &[u8]) -> io::Result<()> {
    fs::create_dir_all(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    let mut output = fs::File::create_new(path)?;
    io::copy(&mut reader.take(expected.len() as u64 + 1), &mut output)?;
    drop(output);
    if fs::read(path)? != expected {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn board() -> Package {
        let xml = br##"<project source="2.16.2.2.jar" version="1.0"><lib name="0" desc="#Wiring"/>
            <main name="board"/><circuit name="board">
            <comp lib="0" name="Pin" loc="(20,40)"><a name="label" val="A"/></comp>
            <wire from="(20,40)" to="(80,40)"/>
            <comp lib="0" name="Pin" loc="(80,40)"><a name="label" val="Y"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
            </circuit></project>"##;
        let doc = Document::from_bytes("board.circ".into(), None, xml.to_vec(), false).unwrap();
        Package::new(&doc, &BTreeMap::new()).unwrap()
    }

    #[test]
    fn only_an_explicit_output_folder_can_replace_an_unusable_temp_root() {
        let parent = tempfile::tempdir().unwrap();
        let bad = parent.path().join("file");
        fs::write(&bad, b"sentinel").unwrap();
        assert!(scratch(&bad, None).is_err());
        assert!(
            scratch(&bad, Some(&bad))
                .unwrap_err()
                .contains("verify the ZIP")
        );
        let preferred = scratch(parent.path(), Some(&bad)).unwrap();
        assert_eq!(preferred.path().parent(), Some(parent.path()));
        let fallback = scratch(&bad, Some(parent.path())).unwrap();
        assert_eq!(fallback.path().parent(), Some(parent.path()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(fallback.path()).unwrap().permissions().mode() & 0o077,
                0
            );
        }
        let path = fallback.path().to_owned();
        let package = board();
        let mut archive = package.archive().unwrap();
        archive.bytes.truncate(archive.bytes.len() / 2);
        assert!(
            package
                .verify(&archive.bytes, &package.record().unwrap(), fallback)
                .is_err()
        );
        assert!(!path.exists());
        assert_eq!(fs::read(bad).unwrap(), b"sentinel");
    }

    #[test]
    fn trial_uses_only_the_newly_unpacked_editable_entry() {
        let mut package = board();
        let archive = package.archive().unwrap();
        assert_eq!(archive.verification.trial, Trial::Completed);
        let record = package.record().unwrap();
        let payload = package.entries.get_mut("project/board.circ").unwrap();
        let byte = payload.iter_mut().find(|b| **b == b'Y').unwrap();
        *byte = b'Z';
        assert!(
            package
                .verify(&archive.bytes, &record, tempfile::tempdir().unwrap())
                .is_err()
        );
        assert!(
            package
                .verify(
                    &archive.bytes[..archive.bytes.len() / 2],
                    &record,
                    tempfile::tempdir().unwrap()
                )
                .is_err()
        );
        assert!(package.archive().is_ok());
    }

    #[test]
    fn an_unsupported_circuit_stays_editable_without_a_successful_trial() {
        let mut package = board();
        let main = package.main.clone();
        let xml = String::from_utf8(package.entries[&main].clone())
            .unwrap()
            .replace("name=\"Pin\"", "name=\"UnknownPart\"");
        package.entries.insert(main, xml.into_bytes());
        assert_eq!(
            package.archive().unwrap().verification.trial,
            Trial::Unavailable
        );
    }

    #[test]
    fn a_standalone_root_resolves_only_its_own_libraries_and_back_references() {
        let mut package = board();
        package.entries.clear();
        package.entries.insert("board.circ".into(), Vec::new());
        package
            .entries
            .insert("libraries/part.circ".into(), Vec::new());
        package
            .require_file("board.circ", "libraries/part.circ")
            .unwrap();
        package
            .require_file("libraries/part.circ", "../board.circ")
            .unwrap();
        assert!(package.require_file("board.circ", "../board.circ").is_err());
        assert!(
            package
                .require_file("libraries/part.circ", "../../board.circ")
                .is_err()
        );
    }

    #[test]
    fn a_reference_cannot_use_the_authors_directory_or_the_other_copy() {
        let mut package = board();
        let main = &package.main;
        package
            .entries
            .insert("logisim/sibling.circ".into(), package.entries[main].clone());
        for path in [
            "/outside.circ",
            "C:/outside.circ",
            "../logisim/sibling.circ",
            "BOARD.circ",
            "missing.circ",
        ] {
            assert!(package.require_file(main, path).is_err(), "{path}");
        }
        assert!(
            package
                .require_file("project/libraries/inner.circ", "../board.circ")
                .is_ok()
        );
        assert!(package.require_file(main, "missing/../board.circ").is_err());
        let data = String::from_utf8(package.entries[main].clone())
            .unwrap()
            .replace("<main", r#"<lib name="2" desc="file#missing.circ"/><main"#);
        package.entries.insert(main.clone(), data.into_bytes());
        assert!(package.archive().is_err());
    }

    #[test]
    fn one_changed_jar_invalidates_the_inventory_even_when_the_main_digest_matches() {
        let mut package = board();
        let jar = "project/libraries/small.jar";
        let main = package.main.clone();
        let xml = String::from_utf8(package.entries[&main].clone()).unwrap().replace(
            "<main", r#"<lib name="2" desc="jar#libraries/small.jar#example.Tools"><tool name="Demo"/></lib><main"#);
        package.entries.insert(main, xml.into_bytes());
        package.add_entry(jar.into(), b"first".to_vec()).unwrap();
        let record = |p: &Package| -> serde_json::Value {
            serde_json::from_slice(&p.record().unwrap()).unwrap()
        };
        let before = record(&package);
        let archive = package.archive().unwrap();
        assert_eq!(archive.verification.files, 2);
        assert_eq!(archive.verification.trial, Trial::ExternalLibraries);
        package.entries.insert(jar.into(), b"other".to_vec());
        let after = record(&package);
        assert_eq!(before["artifactSha256"], after["artifactSha256"]);
        assert_ne!(before["files"][jar], after["files"][jar]);
        assert!(
            package
                .verify(
                    &archive.bytes,
                    &package.record().unwrap(),
                    tempfile::tempdir().unwrap()
                )
                .is_err()
        );
    }
}
