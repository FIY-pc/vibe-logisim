//! Insert a device at a private output stem or one receiver's private branch.
use super::{
    Action, Document, Edit, End, HashMap, Native, Observation, Request, Terminal, assert_isolated,
    batch, branch, contacts, nets, observe, passive, replacement, verify,
};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Insert {
    pub source: Terminal,
    pub input: Terminal,
    pub output: Terminal,
}

/// Place the previously isolated device between the original driver and all
/// of its old loads. The new input must not reappear among those loads.
pub async fn insert_after(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    request: &Insert,
) -> Result<Edit, String> {
    let before = observe(native, doc, circuit).await?;
    let (old, source) = request.source.resolve(&before)?;
    let (new, input) = request.input.resolve(&before)?;
    let (out, output) = request.output.resolve(&before)?;
    if old.id == new.id
        || new.id != out.id
        || passive(old)
        || passive(new)
        || source.direction.as_deref() != Some("output")
        || input.direction.as_deref() != Some("input")
        || output.direction.as_deref() != Some("output")
    {
        return Err("请选择原驱动输出和另一元件上的输入、输出端".into());
    }
    if source.width != input.width || input.width != output.width || source.bits.is_empty() {
        return Err("插入端口的位宽必须与原输出一致".into());
    }
    // Also guard against another input on the new device already tapping
    // the old bus. Joining it to the output would introduce self-feedback.
    assert_isolated(
        &before,
        &new.ends.iter().map(|e| (new.id.clone(), e.index)).collect(),
    )?;
    replacement(&before, source, source)?;
    let original: std::collections::HashSet<_> = nets(source).collect();
    if !before.components.iter().any(|c| {
        !passive(c)
            && c.ends.iter().any(|e| {
                e.direction.as_deref() == Some("input") && nets(e).any(|n| original.contains(n))
            })
    }) {
        return Err("原输出没有可确认的负载".into());
    }

    let (mut edits, junction) = branch::detach_to_contact(&before, source.location)?;
    if edits.is_empty() {
        return Err("没有可单独切开的输出支线".into());
    }
    let preview = |edits: &Vec<Edit>| {
        doc.preview(
            &doc.revision(),
            circuit,
            Edit::Batch {
                edits: edits.clone(),
            },
        )
        .map_err(|e| e.to_string())
    };
    // Reconnect the old fan-out first. Its junction may be a plain T on
    // retained copper, hence routing starts there rather than at the device.
    let cut = observe(native, &preview(&edits)?, circuit).await?;
    let mut start = output.clone();
    start.location = junction;
    let points = cut.route(&start, output, &[])?;
    edits.push(Edit::Wire { points });
    let routed = observe(native, &preview(&edits)?, circuit).await?;
    let points = routed.route(source, input, &[])?;
    edits.push(Edit::Wire { points });
    let after = observe(native, &preview(&edits)?, circuit).await?;
    after.preserves(&before)?;
    request.source.resolve(&after)?;
    request.input.resolve(&after)?;
    request.output.resolve(&after)?;

    // Exactly two terminals change equivalence class. Original loads (even
    // permuted or shared bit slices) stay together, now driven by output.
    let mut expected = contacts(&before);
    for (i, (bus, free)) in nets(source).zip(nets(input)).enumerate() {
        expected.insert((&old.id, source.index, i), free);
        expected.insert((&new.id, output.index, i), bus);
    }
    verify(
        expected.clone(),
        expected,
        contacts(&after),
        &HashMap::new(),
    )?;
    Ok(Edit::Batch { edits })
}

/// A regular Place edit, one existing input and the zero-based native
/// input and output indices to use on the new component.
#[derive(Deserialize)]
pub struct InsertBefore {
    pub target: Terminal,
    pub edit: Edit,
    pub entry: u32,
    pub output: u32,
}

fn driver(scene: &Observation, receiver: &End) -> Result<Terminal, String> {
    // Check uniqueness per bit before looking for a whole, ordered bus.
    replacement(scene, receiver, receiver)?;
    for part in scene.components.iter().filter(|c| !passive(c)) {
        for end in &part.ends {
            if end.direction.as_deref() == Some("output") && nets(end).eq(nets(receiver)) {
                scene.require_known(part, end)?;
                return Ok(Terminal {
                    component: part.id.clone(),
                    port: end.index,
                });
            }
        }
    }
    Err("原输入需要同位宽、同位序的单一驱动端".into())
}

/// Free one receiver's private branch before placing the device. Placing
/// first can short its output to the old driver and change the cut itself.
/// Requires one active driver carrying the entire input bus in order.
/// Other loads stay on that driver and unused new terminals remain free.
/// Returns a checked draft without modifying the original document.
pub async fn insert_before(
    native: &mut Native,
    doc: &Document,
    circuit: &str,
    request: &InsertBefore,
) -> Result<Document, String> {
    let Edit::Place { location, .. } = request.edit else {
        return Err("请指定一个要插入的元件".into());
    };
    let before = observe(native, doc, circuit).await?;
    let (part, receiver) = request.target.resolve(&before)?;
    if passive(part) || receiver.direction.as_deref() != Some("input") {
        return Err("请选择要插入元件的接收端".into());
    }
    if before.components.iter().any(|c| c.location == location) {
        return Err("插入位置已有元件".into());
    }
    let source = driver(&before, receiver)?;
    let (mut edits, junction) = branch::detach_to_contact(&before, receiver.location)?;
    if edits.is_empty() {
        return Err("没有可单独切开的输入支线".into());
    }
    edits.push(request.edit.clone());
    let preview = doc
        .preview(&doc.revision(), circuit, Edit::Batch { edits })
        .map_err(|e| e.to_string())?;
    let cut = observe(native, &preview, circuit).await?;
    cut.preserves(&before)?;
    crate::routing::assert_collision(&before, &cut.components)?;
    let new = cut
        .components
        .iter()
        .find(|c| c.location == location)
        .ok_or("找不到插入的元件")?;
    if passive(new) {
        return Err("插入的元件需要独立的输入和输出端口".into());
    }

    // None of the new terminals, even the ones left for the caller, may
    // land on surviving copper. The old receiver must also be free.
    let mut free = std::collections::BTreeSet::from([(part.id.clone(), receiver.index)]);
    for end in &new.ends {
        cut.require_known(new, end)?;
        free.insert((new.id.clone(), end.index));
    }
    assert_isolated(&cut, &free)?;
    let retained = |id: &str, index| id != part.id || index != receiver.index;
    let mut original = contacts(&before);
    original.retain(|&(id, index, _), _| retained(id, index));
    let mut remaining = contacts(&cut);
    remaining.retain(|&(id, index, _), _| id != new.id && retained(id, index));
    verify(original.clone(), original, remaining, &HashMap::new())?;

    // Reuse the original branch point so even a nearby fan-out stays put.
    let at_port = cut
        .components
        .iter()
        .flat_map(|c| &c.ends)
        .any(|end| end.location == junction);
    let terminal = |port| Terminal {
        component: new.id.clone(),
        port,
    };
    let entry = Request {
        source,
        target: terminal(request.entry),
        tap: (!at_port).then_some(junction),
        via: vec![],
    };
    let output = Request {
        source: terminal(request.output),
        target: request.target.clone(),
        tap: None,
        via: vec![],
    };
    let links = [(Action::Connect, &entry), (Action::Connect, &output)];
    batch::checked_in(native, &preview, circuit, &links, cut)
        .await?
        .map(|(_, candidate)| candidate)
        .ok_or_else(|| "未能插入新元件".into())
}
