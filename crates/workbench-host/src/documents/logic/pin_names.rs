//! Optional labels for desktop checks on a fresh sheet. Both simulation
//! engines, the synthesizer, and the preview painter address pins by name.
//! Resolve the exact same labels on a private revision for all of them.
//! Only an explicitly applied logic preview can persist the label edits.
use super::{binding::visible_name, invalid, spec::valid_name};
use crate::Result;
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
};
use vibe_circuit_document::{BuiltinLibrary, Document, Edit};

pub(crate) type PinNames = BTreeMap<String, String>;

pub(super) fn edits(names: &PinNames) -> impl Iterator<Item = Edit> + '_ {
    names.iter().map(|(id, name)| Edit::Attributes {
        id: id.clone(),
        values: BTreeMap::from([("label".into(), name.clone())]),
    })
}

pub(crate) fn named<'a>(
    doc: &'a Document,
    circuit: &str,
    names: &PinNames,
) -> Result<Cow<'a, Document>> {
    if names.is_empty() {
        return Ok(Cow::Borrowed(doc));
    }
    if names.len() > 512 {
        return Err(invalid("未命名引脚超过 512 个，请先给部分引脚设置标签。"));
    }
    let wiring = doc
        .builtin_id(BuiltinLibrary::Wiring)?
        .ok_or("找不到线路元件库。")?;
    let page = doc.circuit_view(circuit)?.ok_or("找不到电路。")?;
    let mut reserved = BTreeSet::new();
    let mut remaining = names.len();
    for c in &page.components {
        let label = c.attributes.get("label").map(String::as_str).unwrap_or("");
        if !label.trim().is_empty() {
            reserved.insert(label.to_owned());
            reserved.extend(visible_name(label));
        }
        if names.contains_key(&c.id) {
            if c.name != "Pin" || c.library.as_ref() != Some(&wiring) || !label.trim().is_empty() {
                return Err(invalid("只能为没有标签的线路引脚指定名称。"));
            }
            remaining -= 1;
        }
    }
    if remaining != 0 {
        return Err(invalid("引脚已改变，请重新打开。"));
    }
    for name in names.values() {
        if !valid_name(name) || !reserved.insert(name.clone()) {
            return Err(invalid("引脚名重复或无效。请在引脚属性中修改标签。"));
        }
    }
    let copy = doc.preview(
        &doc.revision(),
        circuit,
        Edit::Batch {
            edits: edits(names).collect(),
        },
    )?;
    Ok(Cow::Owned(copy))
}
