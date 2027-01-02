//! A program is part of a ROM definition. An experiment that loads a
//! different image uses a separate draft, never the user's active memory.
use crate::{Document, Edit, Result, err, invalid, text};
use serde::Deserialize;
use serde_json::{Value, json};
use vibe_circuit_document::Component;

struct Rom {
    part: Component,
    address: u8,
    width: u8,
}

impl Rom {
    fn selected(doc: &Document, req: &Value) -> Result<Self> {
        let id = text(req, "component")?;
        let part = doc
            .circuit_view(text(req, "circuit")?)?
            .and_then(|c| c.components.into_iter().find(|part| part.id == id))
            .ok_or_else(|| invalid("Component not found."))?;
        if part.name != "ROM"
            || !doc
                .snapshot()
                .libraries()
                .iter()
                .any(|(id, name)| part.library.as_ref() == Some(id) && name == "#Memory")
        {
            return Err(invalid("Select a ROM from the Memory library."));
        }
        let width = |name| -> Result<u8> {
            part.attributes.get(name).map_or(Ok(8), |s| {
                s.parse().map_err(|_| invalid("Invalid ROM bit width."))
            })
        };
        let address = width("addrWidth")?;
        let width = width("dataWidth")?;
        if !(2..=16).contains(&address) || !(1..=32).contains(&width) {
            return Err(invalid(
                "ROM addresses must be 2 to 16 bits wide and data words must be 1 to 32 bits wide.",
            ));
        }
        Ok(Self {
            part,
            address,
            width,
        })
    }

    fn words(&self) -> Result<Vec<u32>> {
        let mut values = match self
            .part
            .attributes
            .get("contents")
            .filter(|s| !s.trim().is_empty())
        {
            None => vec![],
            Some(text) => vibe_logisim_runtime::rom_words(text, self.address, self.width)
                .map_err(|e| err("ROM", e))?,
        };
        values.resize(1 << self.address, 0);
        Ok(values)
    }
}

pub(super) fn read(doc: &Document, req: &Value) -> Result<Value> {
    Ok(json!(Rom::selected(doc, req)?.words()?))
}

pub(super) fn load(doc: &Document, req: &Value) -> Result<Document> {
    let rom = Rom::selected(doc, req)?;
    let words = Vec::<u32>::deserialize(&req["words"])
        .map_err(|_| invalid("ROM words must be unsigned integers."))?;
    let at = Option::<usize>::deserialize(&req["at"])
        .map_err(|_| invalid("Invalid starting address."))?;
    let start = at.unwrap_or(0);
    let capacity = 1usize << rom.address;
    if start >= capacity || words.len() > capacity - start {
        return Err(err(
            "ROM",
            format!("The write exceeds the ROM capacity of {capacity} words."),
        ));
    }
    if let Some(i) = words
        .iter()
        .position(|&v| rom.width < 32 && v >= 1 << rom.width)
    {
        return Err(err(
            "ROM",
            format!(
                "The value at address {} exceeds the {}-bit data width.",
                start + i,
                rom.width
            ),
        ));
    }
    let mut image = if at.is_some() {
        rom.words()?
    } else {
        vec![0; capacity]
    };
    image[start..start + words.len()].copy_from_slice(&words);
    if rom.words().is_ok_and(|old| old == image) && rom.part.attributes.contains_key("contents") {
        return Ok(doc.clone());
    }
    let contents = vibe_logisim_runtime::encode_rom(&image, rom.address, rom.width);
    doc.preview(
        text(req, "revision")?,
        text(req, "circuit")?,
        Edit::Attributes {
            id: rom.part.id,
            values: [("contents".into(), contents)].into(),
        },
    )
    .map_err(Into::into)
}
