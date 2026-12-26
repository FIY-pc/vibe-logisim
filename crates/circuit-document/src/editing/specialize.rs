//! A shallow copy of a local definition. Only the selected call site changes.
use super::{Sheet, Splices, Tree, check_name, display, find, stale};
use crate::{CircuitHeader, Document, Error, Result};
use std::collections::HashMap;

fn invalid(message: &str) -> Error {
    Error::InvalidCommand(message.into())
}

// A new definition must not accidentally satisfy a dangling reference elsewhere.
// Check the original graph iteratively, including definitions outside main.
pub(crate) fn check_graph(sheets: &[CircuitHeader]) -> Result<()> {
    let index: HashMap<_, _> = sheets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.name.as_str(), i))
        .collect();
    let mut uses = vec![0usize; sheets.len()];
    for child in sheets.iter().flat_map(|s| &s.children) {
        let i = index
            .get(child.as_str())
            .ok_or_else(|| Error::InvalidCommand(format!("找不到引用的子电路 {child}")))?;
        uses[*i] += 1;
    }
    let mut roots: Vec<_> = (0..sheets.len()).filter(|&i| uses[i] == 0).collect();
    while let Some(i) = roots.pop() {
        for child in &sheets[i].children {
            let j = index[child.as_str()];
            uses[j] -= 1;
            if uses[j] == 0 {
                roots.push(j);
            }
        }
    }
    if uses.iter().any(|&count| count != 0) {
        return Err(invalid("电路存在循环引用"));
    }
    Ok(())
}

pub(crate) fn peripheral(tree: &Tree, part: usize) -> bool {
    tree.named(part, "a").any(|a| {
        matches!(
            tree.get(a, "name").as_ref(),
            crate::display::KEY
                | crate::display::LEGACY_KEY
                | crate::button::KEY
                | crate::mouse::KEY
                | "vibePicture"
        )
    })
}

pub(crate) fn copy(doc: &Document, parent: &str, id: &str, name: &str) -> Result<String> {
    let tree = &doc.source.tree;
    check_name(tree, name)?;
    if name.trim() != name || name.chars().any(char::is_control) {
        return Err(invalid("子电路名称不能包含控制字符或首尾空格"));
    }
    let sheet = Sheet::new(tree, find(tree, parent)?)?;
    let part = sheet.comps.iter().find(|c| c.id == id).ok_or_else(stale)?;
    if part.library.is_some() {
        return Err(invalid("请选择本文件中的子电路实例"));
    }
    if sheet
        .comps
        .iter()
        .any(|c| c.node != part.node && c.location == part.location)
    {
        return Err(invalid("此处有元件重叠，无法唯一确定实例"));
    }
    let source = find(tree, &part.name)?;
    if display::is_carrier(tree, source)
        || peripheral(tree, part.node)
        || tree.named(source, "comp").any(|c| peripheral(tree, c))
    {
        return Err(invalid("无法直接复制外设定义或其绑定"));
    }
    check_graph(&doc.snapshot().circuit_headers())?;
    // An empty lib attribute can be treated as no library by Logisim,
    // while the document's local reference index requires it to be absent.
    if tree
        .named(tree.root(), "circuit")
        .flat_map(|c| tree.named(c, "comp"))
        .any(|c| tree.attr(c, "lib").is_some_and(|lib| lib.is_empty()))
    {
        return Err(invalid("元件的库标识为空，无法确认子电路引用"));
    }
    for group in tree
        .named(tree.root(), "toolbar")
        .chain(tree.named(tree.root(), "mappings"))
    {
        if tree
            .named(group, "tool")
            .any(|t| tree.get(t, "lib").is_empty() && tree.get(t, "name") == name)
        {
            return Err(invalid("已有工具引用了这个名称"));
        }
    }
    let copy = renamed(tree, source, name)?;
    let mut out = Splices::new(tree);
    out.set(part.node, "name", name);
    let last = tree.named(tree.root(), "circuit").last().unwrap_or(source);
    out.insert_copy_after(last, source, copy)?;
    out.finish()
}

pub(crate) fn renamed<'a>(tree: &'a Tree, source: usize, name: &str) -> Result<Splices<'a>> {
    let mut copy = Splices::new(tree);
    copy.set(source, "name", name);
    let mut declarations = tree
        .named(source, "a")
        .filter(|&a| tree.get(a, "name") == "circuit");
    if let Some(a) = declarations.next() {
        if declarations.next().is_some() || tree.property(a) != tree.get(source, "name") {
            return Err(invalid("子电路名称与定义不一致"));
        }
        copy.set_property(a, name)?;
    }
    Ok(copy)
}
