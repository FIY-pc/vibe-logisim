//! A program is part of a ROM definition. An experiment that loads a
//! different image uses a separate draft, never the user's active memory.
use crate::{Document, Edit, Result, err, invalid, text};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fmt::Write;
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
            .ok_or_else(|| invalid("找不到元件"))?;
        if part.name != "ROM"
            || !doc
                .snapshot()
                .libraries()
                .iter()
                .any(|(id, name)| part.library.as_ref() == Some(id) && name == "#Memory")
        {
            return Err(invalid("请选择存储器库里的 ROM"));
        }
        let width = |name| -> Result<u8> {
            part.attributes
                .get(name)
                .map_or(Ok(8), |s| s.parse().map_err(|_| invalid("ROM 位宽无效")))
        };
        let address = width("addrWidth")?;
        let width = width("dataWidth")?;
        if !(2..=16).contains(&address) || !(1..=32).contains(&width) {
            return Err(invalid("当前支持 2 至 16 位地址和 1 至 32 位数据的 ROM"));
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

    fn encode(&self, words: &[u32]) -> String {
        let count = words.iter().rposition(|&v| v != 0).map_or(1, |i| i + 1);
        let mut out = format!("addr/data: {} {}", self.address, self.width);
        for (index, run) in words[..count].chunk_by(|x, y| x == y).enumerate() {
            out.push(if index % 8 == 0 { '\n' } else { ' ' });
            if run.len() >= 4 {
                write!(out, "{}*{:x}", run.len(), run[0]).unwrap();
            } else {
                for (i, value) in run.iter().enumerate() {
                    if i != 0 {
                        out.push(' ');
                    }
                    write!(out, "{value:x}").unwrap();
                }
            }
        }
        out.push('\n');
        out
    }
}

pub(super) fn read(doc: &Document, req: &Value) -> Result<Value> {
    Ok(json!(Rom::selected(doc, req)?.words()?))
}

pub(super) fn load(doc: &Document, req: &Value) -> Result<Document> {
    let rom = Rom::selected(doc, req)?;
    let words =
        Vec::<u32>::deserialize(&req["words"]).map_err(|_| invalid("ROM 需要无符号整数"))?;
    let at = Option::<usize>::deserialize(&req["at"]).map_err(|_| invalid("起始地址无效"))?;
    let start = at.unwrap_or(0);
    let capacity = 1usize << rom.address;
    if start >= capacity || words.len() > capacity - start {
        return Err(err("ROM", format!("写入超出 ROM 的 {capacity} 个地址")));
    }
    if let Some(i) = words
        .iter()
        .position(|&v| rom.width < 32 && v >= 1 << rom.width)
    {
        return Err(err(
            "ROM",
            format!("地址 {} 的数据超出 {} 位", start + i, rom.width),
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
    let contents = rom.encode(&image);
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
