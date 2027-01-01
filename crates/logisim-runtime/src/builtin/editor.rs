use super::{Attrs, Gate, Kind, Library, Part, Point, Result, Revision, tools};
use crate::{SymbolSource, evaluation::clocked, xml, xml_json};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{
    Value, json,
    value::{RawValue, to_raw_value},
};
use std::collections::BTreeMap;
use xmltree::Element;

// All strings are static paths. Document text never enters the icon.
fn icon(kind: Kind) -> String {
    let shape = match kind {
        Kind::Subcircuit(_) => "M4 5H18V17H4Z M1 8H4 M1 14H4 M18 11H21 M9 6Q11 10 13 6",
        Kind::Pin => "M3 5H14L19 11L14 17H3Z M19 11H22",
        Kind::Tunnel => "M2 5H14L19 11L14 17H2Z M7 8H12 M9.5 8V14",
        Kind::Power => "M11 19V4 M5 9L11 4L17 9",
        Kind::Ground => "M11 3V11 M4 11H18 M6 14H16 M9 17H13",
        Kind::Clock => "M3 3H19V19H3Z M6 14H11V8H16",
        Kind::Constant => "M4 4H18V18H4Z M9 10L12 8V14",
        Kind::Gate(g) if g.unary() => "M1 11H5 M5 4L16 11L5 18Z M16 11H22",
        Kind::Gate(Gate::And | Gate::Nand) => "M1 7H5 M1 15H5 M5 4H10A7 7 0 0 1 10 18H5Z M17 11H22",
        Kind::Gate(Gate::Xor | Gate::Xnor) => {
            "M1 7H7 M1 15H7 M3 4Q8 11 3 18 M6 4Q14 4 17 11Q14 18 6 18Q11 11 6 4Z M17 11H22"
        }
        _ => "M1 7H6 M1 15H6 M4 4Q14 4 17 11Q14 18 4 18Q9 11 4 4Z M17 11H22",
    };
    let bubble = if matches!(kind,Kind::Gate(g) if g.inverted()) {
        r#"<circle cx="18.5" cy="11" r="1.8" fill="white"/>"#
    } else {
        ""
    };
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="#383d46" stroke-width="1.5" stroke-linejoin="round"><path d="{shape}"/>{bubble}</svg>"##
    );
    format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg))
}

fn bounds([x, y, width, height]: [i32; 4]) -> Value {
    json!({"x":x,"y":y,"width":width,"height":height})
}

impl Library {
    pub fn catalog(&self, circuit: &str) -> Value {
        let mut groups: Vec<_> = self
            .names
            .iter()
            .filter_map(|(id, d)| {
                let name = d.strip_prefix('#')?;
                let mut factories = tools(d);
                if self.unavailable_reader.is_some()
                    && Self::known_reader(&self.revision)
                    && !self.revision.custom_component_tools()
                {
                    factories.extend_from_slice(clocked::standard_tools(d));
                }
                let entries: Vec<_> = factories
                    .into_iter()
                    .map(|k| {
                        let n = clocked::factory_name(k);
                        xml(
                            "tool",
                            &[
                                ("factory", n.into()),
                                ("icon", icon(k)),
                                ("label", n.into()),
                                ("name", n.into()),
                            ],
                            vec![],
                        )
                    })
                    .collect();
                (!entries.is_empty()).then(|| {
                    xml(
                        "group",
                        &[
                            ("id", id.clone()),
                            ("name", name.into()),
                            ("label", name.into()),
                        ],
                        entries,
                    )
                })
            })
            .collect();
        let tools = self
            .choices(circuit)
            .into_iter()
            .map(|(name, disabled)| {
                let mut attrs = vec![
                    ("factory", name.into()),
                    ("icon", icon(Kind::Subcircuit(0))),
                    ("label", name.into()),
                    ("name", name.into()),
                ];
                if let Some(reason) = disabled {
                    attrs.push(("disabled", reason.into()));
                }
                xml("tool", &attrs, vec![])
            })
            .collect();
        groups.push(xml(
            "group",
            &[
                ("id", String::new()),
                ("name", "Subcircuits".into()),
                ("label", "当前文件的子电路".into()),
            ],
            tools,
        ));
        xml_json(&xml("result", &[], groups))
    }

    pub fn symbols(
        &self,
        revision: &Revision,
        circuit: &str,
        items: &[SymbolSource],
    ) -> Result<Box<RawValue>> {
        // A subset of cached glyphs cannot attest to the widths of a
        // mixed sheet. Ask the original reader for the entire answer.
        let errors = match self.sheet(revision, circuit).and_then(|s| s.width_errors()) {
            Ok(points) => points,
            Err(e) if self.compatibility => return Err(e),
            Err(_) => vec![],
        };
        let mut placed = BTreeMap::new();
        if items
            .iter()
            .any(|i| matches!(i, SymbolSource::Placed { .. }))
        {
            for c in revision
                .circuit_view(circuit)
                .map_err(|e| e.to_string())?
                .ok_or("找不到电路")?
                .components
            {
                placed.insert(c.id.clone(), c);
            }
        }
        let symbols: Vec<_> = items
            .iter()
            .map(|item| {
                let part = match item {
                    SymbolSource::Placed { id } => placed
                        .get(id)
                        .ok_or_else(|| "元件不存在".to_string())
                        .and_then(|c| self.placed(c)),
                    SymbolSource::Made {
                        library,
                        name,
                        attributes,
                    } => self.resolve(library.as_deref(), name, attributes, false),
                };
                match part {
                    // A checked electrical layout does not supply the reader's artwork.
                    Ok(p) if !p.editor_ports.is_empty() => {
                        Ok(json!({"error": self.unavailable_reader}))
                    }
                    Ok(p) => Ok(p.symbol()),
                    Err(error) if self.compatibility => Err(error),
                    Err(error) if self.legacy => {
                        Ok(json!({"error":error, "requiredRuntime":"2.15"}))
                    }
                    Err(error) => Ok(json!({"error":error})),
                }
            })
            .collect::<Result<_>>()?;
        to_raw_value(&json!({"symbols":symbols,"widthErrors":errors})).map_err(|e| e.to_string())
    }

    pub fn properties(
        &self,
        revision: &Revision,
        circuit: &str,
        id: &str,
        values: Attrs,
        list: bool,
    ) -> Result<Value> {
        let mut c = revision
            .circuit_view(circuit)
            .map_err(|e| e.to_string())?
            .ok_or("找不到电路")?
            .components
            .into_iter()
            .find(|p| p.id == id)
            .ok_or("元件不存在")?;
        // Never use a new, supported set of attributes to reinterpret an
        // existing layout we couldn't read (e.g. combined -> separate RAM).
        if self.unavailable_reader.is_some()
            && !values.is_empty()
            && c.library
                .as_ref()
                .and_then(|id| self.names.get(id))
                .and_then(|group| clocked::standard_kind(group, &c.name))
                .is_some()
        {
            self.placed(&c)?;
        }
        // The inspector can reduce a gate's arity. Remove only its old
        // out-of-range default inversion flags, never an unsupported input.
        if let Some(count) = values.get("inputs").and_then(|v| v.parse::<usize>().ok()) {
            self.placed(&c)?;
            c.attributes.retain(|name, v| {
                v != "false"
                    || !name
                        .strip_prefix("negate")
                        .and_then(|i| i.parse::<usize>().ok())
                        .is_some_and(|i| i >= count)
            });
        }
        c.attributes.extend(values);
        let part = self.placed(&c)?;
        let mut children = if list { part.fields(self) } else { vec![] };
        children.push(part.element(&[]));
        Ok(xml_json(&xml("result", &[], children)))
    }

    pub fn template(
        &self,
        library: Option<&str>,
        name: &str,
        placement: Option<(&Revision, &str, Point)>,
        attrs: &Attrs,
    ) -> Result<Value> {
        let part = self.resolve(library, name, attrs, false)?;
        let [x, y, w, h] = part.bounds();
        let mut children = vec![xml(
            "bounds",
            &[
                ("x", x.to_string()),
                ("y", y.to_string()),
                ("width", w.to_string()),
                ("height", h.to_string()),
            ],
            vec![],
        )];
        for (index, offset) in part.ports().iter().enumerate() {
            let direction = part.direction(index);
            let mut port = xml(
                "port",
                &[
                    ("x", offset.x.to_string()),
                    ("y", offset.y.to_string()),
                    ("direction", direction.into()),
                    ("width", part.width(index).to_string()),
                    ("index", index.to_string()),
                    ("exclusive", (direction == "output").to_string()),
                ],
                vec![],
            );
            if let Some(pin) = part.spec.interface.ports.get(index)
                && !pin.label.is_empty()
            {
                port.attributes
                    .insert("runtimeTooltip".into(), pin.label.clone());
            }
            if let Some(role) = part.editor_role(index) {
                port.attributes.insert("semanticRole".into(), role.into());
            }
            if let Some(tip) = part.editor_tooltip(index) {
                port.attributes.insert("runtimeTooltip".into(), tip.into());
            }
            children.push(port);
        }
        children.extend(part.fields(self));
        let at = if let Some((rev, current, at)) = placement {
            if library.is_none() {
                self.check_child(current, name)?;
            }
            // Existing peripheral carriers have an electrical model even when
            // the standalone palette cannot create their desktop appearance.
            let sheet = self.sheet(rev, current).or_else(|_| {
                let mut electrical = Library::electrical_library(rev)?;
                electrical.unavailable_reader = self.unavailable_reader.clone();
                electrical.sheet(rev, current)
            })?;
            part.validate_placement(&sheet, at)?;
            at
        } else {
            Point { x: 0, y: 0 }
        };
        let mut element = vec![
            ("name", name.into()),
            ("loc", format!("({},{})", at.x, at.y)),
        ];
        if let Some(lib) = library {
            element.push(("lib", lib.into()));
        }
        children.push(part.element(&element));
        let mut options = vec![("factory", name.into()), ("snap", "true".into())];
        if part.editor_ports.is_empty() || part.spec.kind == Kind::Button {
            options.push(("facingAttribute", "facing".into()));
        }
        Ok(xml_json(&xml("result", &options, children)))
    }
}

impl Part {
    pub(super) fn validate_bounds(&self, at: Point) -> Result<()> {
        let [x, y, w, h] = self.bounds();
        for (origin, offset, size) in [(at.x, x, w), (at.y, y, h)] {
            origin
                .checked_add(offset)
                .and_then(|start| start.checked_add(size))
                .ok_or("元件坐标越界")?;
        }
        Ok(())
    }

    fn validate_placement(&self, sheet: &super::Sheet, at: Point) -> Result<()> {
        self.validate_bounds(at)?;
        let ports = self.at(at)?;
        let outputs: std::collections::BTreeSet<_> = ports
            .iter()
            .enumerate()
            .filter(|(i, _)| self.direction(*i) == "output")
            .map(|(_, at)| *at)
            .collect();
        let name = if matches!(self.spec.kind, Kind::Subcircuit(_)) {
            self.spec.interface.name.as_str()
        } else {
            clocked::factory_name(self.spec.kind)
        };
        for c in &sheet.circuit.components {
            if c.location == at && c.name == name {
                return Err("此位置已有相同元件".into());
            }
            let other = &sheet.parts[&c.id];
            if !outputs.is_empty()
                && other
                    .at(c.location)?
                    .iter()
                    .enumerate()
                    .any(|(i, port)| other.direction(i) == "output" && outputs.contains(port))
            {
                return Err("此位置与已有元件冲突，请换一个位置".into());
            }
        }
        Ok(())
    }
    fn symbol(&self) -> Value {
        let (ops, ink) = self.drawing(&[], None);
        let ports: Vec<_> = self
            .ports()
            .into_iter()
            .enumerate()
            .map(|(i, pt)| {
                json!({
                    "index":i,"x":pt.x,"y":pt.y,"width":self.width(i),"direction":self.direction(i)
                })
            })
            .collect();
        json!({"bounds":bounds(self.bounds()),"ink":bounds(ink),"ports":ports,"ops":ops})
    }

    fn element(&self, attrs: &[(&str, String)]) -> Element {
        let data = self
            .attrs
            .iter()
            .map(|(key, v)| xml("a", &[("name", key.clone()), ("val", v.clone())], vec![]))
            .collect();
        xml("comp", attrs, data)
    }

    fn fields(&self, library: &Library) -> Vec<Element> {
        if !self.editor_ports.is_empty() {
            return self.standard_fields(library.classic);
        }
        let extended = library.compatibility
            || (library.unavailable_reader.is_some() && self.spec.kind == Kind::Clock);
        use super::standard::BITS;
        self.attrs
            .iter()
            .filter_map(|(key, v)| {
                let (title, options): (&str, &[&str]) = match key.as_str() {
                    "label" => ("标签", &[]),
                    "facing" => ("方向", &["north", "south", "east", "west"]),
                    "labelloc" => ("标签位置", &["north", "south", "east", "west"]),
                    "tristate" if extended || !self.spec.output => ("三态", &["true", "false"]),
                    "output" => ("输出引脚", &["true", "false"]),
                    "size" if self.spec.kind == Kind::Gate(Gate::Not) => ("尺寸", &["20", "30"]),
                    "size" => ("尺寸", &["30", "50", "70"]),
                    "inputs" => ("输入数", if extended { &BITS[1..] } else { &BITS[1..8] }),
                    "width" => ("数据位宽", BITS),
                    "labelfont" if extended => ("标签字体", &[]),
                    "labelcolor" if extended => ("标签颜色", &[]),
                    "pull" if extended => ("上拉或下拉", &["none", "up", "down"]),
                    "out" if extended => ("输出值", &["01", "0Z", "Z1"]),
                    "selectedMode" if extended => ("显示方式", &["NormalMode", "MicroMode"]),
                    name if extended && name.starts_with("negate") => {
                        ("输入取反", &["true", "false"])
                    }
                    "value" if extended || self.spec.bits > 1 => ("常量值", &[]),
                    "value" => ("常量值", &["0x0", "0x1"]),
                    "xor" => ("异或方式", &["1", "odd"]),
                    "highDuration" => ("高电平时长", &[]),
                    "lowDuration" => ("低电平时长", &[]),
                    _ => return None,
                };
                let choices = options
                    .iter()
                    .map(|&o| {
                        let label = match o {
                            "none" => "无",
                            "up" => "上拉",
                            "down" => "下拉",
                            "NormalMode" => "常规",
                            "MicroMode" => "紧凑",
                            "true" => "是",
                            "false" => "否",
                            "east" => "向东",
                            "west" => "向西",
                            "north" => "向北",
                            "south" => "向南",
                            "1" if key == "xor" => "恰好一个",
                            "odd" => "奇数个",
                            _ => o,
                        };
                        xml(
                            "option",
                            &[("value", o.into()), ("label", label.into())],
                            vec![],
                        )
                    })
                    .collect();
                let label = if let Some(index) = key
                    .strip_prefix("negate")
                    .and_then(|n| n.parse::<usize>().ok())
                {
                    format!("输入 {} 取反", index + 1)
                } else {
                    title.to_owned()
                };
                Some(xml(
                    "attribute",
                    &[
                        ("name", key.clone()),
                        ("value", v.clone()),
                        ("label", label),
                        ("editable", "true".into()),
                    ],
                    choices,
                ))
            })
            .collect()
    }
}
