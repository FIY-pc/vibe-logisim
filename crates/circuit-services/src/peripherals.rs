//! The native carriers, slots and pin roles must agree with workbench metadata.
use crate::{Result, invalid, package::images};
use vibe_circuit_document::{BuiltinLibrary, Document, Edit, button, display, mouse};

pub(super) fn mouse_batch(edit: &Edit) -> bool {
    let Edit::Batch { edits } = edit else {
        return false;
    };
    let is_mouse =
        |edit: &Edit| matches!(edit,Edit::Attributes{values,..} if values.contains_key(mouse::KEY));
    match edits.as_slice() {
        [first, second] => {
            is_mouse(first)
                && (is_mouse(second)
                    || matches!(second,Edit::Attributes{values,..} if display::definition(values).is_some()))
        }
        [_, _, _, _] => edits
            .iter()
            .all(|e| matches!(e,Edit::Place{attributes,..} if attributes.contains_key(mouse::KEY))),
        _ => false,
    }
}

pub(super) fn check(doc: &Document, circuit: &str, edit: &Edit) -> Result<()> {
    use mouse::Role;
    let check_button = |name: &str, lib: Option<&str>, raw: &str| -> Result<()> {
        if name != "Button"
            || lib.is_none()
            || lib != doc.builtin_id(BuiltinLibrary::Io)?.as_deref()
        {
            return Err(invalid("外设按钮需要 I/O 库的按钮元件"));
        }
        if let Some(icon) = button::icon(raw)? {
            images::check_path(&icon).map_err(invalid)?;
        }
        Ok(())
    };
    let edits = match edit {
        Edit::Batch { edits } if mouse_batch(edit) => edits.as_slice(),
        Edit::Batch { .. } => return Err(invalid("请使用完整的鼠标编辑")),
        _ => std::slice::from_ref(edit),
    };
    let mut anchor = None;
    let mut carrier = None;
    let mut sheet = None;
    for (index, edit) in edits.iter().enumerate() {
        match edit {
            Edit::Place {
                name,
                library,
                location,
                attributes,
            } => {
                if let Some(raw) = attributes.get(button::KEY) {
                    check_button(name, library.as_deref(), raw)?;
                }
                if let Some(raw) = attributes.get(mouse::KEY) {
                    let first = *anchor.get_or_insert(*location);
                    if edits.len() != 4
                        || carrier.get_or_insert_with(|| name.clone()) != name
                        || library.is_none()
                        || library != &doc.builtin_id(BuiltinLibrary::Wiring)?
                        || location.x != first.x
                        || Some(location.y) != first.y.checked_add(index as i32 * 30)
                        || mouse::role_for(name, raw, attributes)?
                            != [Role::X, Role::Y, Role::Buttons, Role::Valid][index]
                    {
                        return Err(invalid("鼠标输入需要同一组 X、Y、按键和有效信号"));
                    }
                }
            }
            Edit::Attributes { id, values }
                if values.contains_key(button::KEY) || values.contains_key(mouse::KEY) =>
            {
                if sheet.is_none() {
                    sheet = doc.circuit_view(circuit)?;
                }
                let part = sheet
                    .as_ref()
                    .and_then(|c| c.components.iter().find(|p| &p.id == id))
                    .ok_or_else(|| invalid("外设已不存在"))?;
                if let Some(raw) = values.get(button::KEY) {
                    if !part.attributes.contains_key(button::KEY) || values.len() != 1 {
                        return Err(invalid("请选择已有的外设按钮"));
                    }
                    check_button(&part.name, part.library.as_deref(), raw)?;
                }
                if let Some(raw) = values.get(mouse::KEY) {
                    let old = part
                        .attributes
                        .get(mouse::KEY)
                        .ok_or_else(|| invalid("鼠标输入已不存在"))?;
                    let role = mouse::role_for(&part.name, old, &part.attributes)?;
                    let mut attrs = part.attributes.clone();
                    attrs.extend(values.clone());
                    let first = *anchor.get_or_insert(part.location);
                    if carrier.get_or_insert_with(|| part.name.clone()) != &part.name
                        || part.library.is_none()
                        || part.library != doc.builtin_id(BuiltinLibrary::Wiring)?
                        || values.keys().any(|k| k != mouse::KEY && k != "width")
                        || role != if index == 0 { Role::X } else { Role::Y }
                        || mouse::role_for(&part.name, raw, &attrs)? != role
                        || (index == 1
                            && (first.x != part.location.x
                                || first.y.checked_add(30) != Some(part.location.y)))
                    {
                        return Err(invalid("鼠标输入的角色或轴位置不匹配"));
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn import_image(
    pending: &mut images::Imports,
    req: &serde_json::Value,
) -> Result<serde_json::Value> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let data = crate::text(req, "data")?;
    if data.len() > images::MAX_DISPLAY_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err(invalid(images::TOO_LARGE));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| invalid(images::BAD_IMAGE))?;
    let image = images::Image::parse(bytes).map_err(invalid)?;
    Ok(serde_json::Value::String(
        images::stage(pending, image).map_err(invalid)?,
    ))
}
