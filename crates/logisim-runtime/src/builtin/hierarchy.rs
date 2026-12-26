//! Circuit definitions belong to one document revision. Port order is
//! spatial, but an instance must stay bound to the pin that produced it.
use super::{Component, Kind, Library, Nets, Offset, Result, Sheet};
use logisim_core::{CircuitDefinition, Id, Interface, MAX_CIRCUITS};
use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};
use vibe_circuit_document::CircuitHeader;

pub(super) struct Symbol {
    id: Id,
    interface: Interface,
    pins: BTreeMap<Id, String>,
}

pub(crate) struct Design {
    pub root: (Sheet, Nets),
    pub children: BTreeMap<String, (Sheet, Nets)>,
}

impl Library {
    pub(super) fn design(&self, root: &str) -> Result<Design> {
        self.resolve_design(root, false)
    }

    // A sheet under inspection can report its own conflicting nets. A
    // simulation and every reachable child still need consistent widths.
    pub(super) fn resolve_design(&self, root: &str, inspect: bool) -> Result<Design> {
        if self.definitions().iter().filter(|d| d.name == root).count() != 1 {
            return Err("找不到电路或电路名不唯一".into());
        }
        let mut pending = BTreeSet::from([root.to_owned()]);
        let mut sheets = BTreeMap::new();
        let (mut parts, mut wires) = (0usize, 0usize);
        // Each reachable sheet is resolved once. The simulation expander
        // then allocates private nets per instance and detects recursion.
        while let Some(name) = pending.pop_first() {
            if sheets.contains_key(&name) {
                continue;
            }
            let sheet = self.sheet(&self.revision, &name)?;
            parts += sheet.parts.len();
            wires += sheet.circuit.wires.len();
            if parts > 4096 || wires > 8192 {
                return Err("电路规模超出内置仿真范围".into());
            }
            for p in sheet.parts.values() {
                match p.spec.kind {
                    Kind::Subcircuit(_) => {
                        pending.insert(p.spec.interface.name.clone());
                    }
                    Kind::Clock if name != root => {
                        return Err("子电路内的时钟需要原版兼容运行时。".into());
                    }
                    _ => {}
                }
            }
            let nets = sheet.nets()?;
            if (!inspect || name != root) && nets.widths.values().any(|&w| w == 0) {
                return Err(format!(
                    "电路“{name}”中有位宽不一致的连接，请检查标出的端口。"
                ));
            }
            sheets.insert(name, (sheet, nets));
        }
        Ok(Design {
            root: sheets.remove(root).ok_or("找不到根电路")?,
            children: sheets,
        })
    }

    pub(super) fn local_palette(&self, current: &str) -> bool {
        let defs = self.definitions();
        defs.len() <= MAX_CIRCUITS
            && defs.iter().any(|d| d.name == current)
            && defs
                .iter()
                .all(|d| d.plain_symbol && self.sheet(&self.revision, &d.name).is_ok())
    }

    fn definitions(&self) -> &[CircuitHeader] {
        self.headers.get_or_init(|| self.revision.circuit_headers())
    }

    // Resolve pins only. Loading a symbol must never recursively open the
    // bodies of its descendants, even in a damaged or recursive project.
    fn symbol(&self, name: &str) -> Result<Symbol> {
        let defs = self.definitions();
        if defs.len() > MAX_CIRCUITS {
            return Err("电路数量超出内置运行时范围".into());
        }
        let mut found = defs.iter().enumerate().filter(|(_, d)| d.name == name);
        let (i, definition) = found
            .next()
            .ok_or_else(|| format!("找不到子电路“{name}”"))?;
        if found.next().is_some() || name.is_empty() || !definition.plain_symbol {
            return Err(format!(
                "子电路“{name}”的外观或名称需要 Logisim 兼容运行时。"
            ));
        }
        let view = self
            .revision
            .circuit_view(name)
            .map_err(|e| e.to_string())?
            .ok_or("缺少子电路")?;
        let mut circuit = logisim_core::Circuit::default();
        let mut pins = BTreeMap::new();
        let mut occupied = BTreeSet::new();
        for c in &view.components {
            if c.name != "Pin" || c.library.is_none() {
                continue;
            }
            let mut pin = self.placed(c)?.spec;
            if pin.kind != Kind::Pin
                || pins.len() >= 256
                || !occupied.insert((c.location.x, c.location.y))
            {
                return Err(format!("子电路“{name}”的引脚需要 Logisim 兼容运行时。"));
            }
            pin.position = Offset::new(c.location.x, c.location.y);
            pins.insert(circuit.add_component(pin), c.id.clone());
        }
        let id = i as Id + 1;
        let interface = CircuitDefinition {
            id,
            name: name.to_owned(),
            circuit,
        }
        .default_interface();
        Ok(Symbol {
            id,
            interface,
            pins,
        })
    }

    pub(super) fn child(&self, name: &str) -> Result<Rc<Symbol>> {
        if let Some(symbol) = self.symbols.borrow().get(name) {
            return symbol.clone();
        }
        let symbol = self.symbol(name).map(Rc::new);
        self.symbols
            .borrow_mut()
            .insert(name.to_owned(), symbol.clone());
        symbol
    }

    /// Unavailable choices are visible in the palette. The placement
    /// request itself rechecks this against the same immutable revision.
    pub(super) fn choices(&self, current: &str) -> Vec<(&str, Option<&'static str>)> {
        let defs = self.definitions();
        let mut blocked = BTreeSet::from([current]);
        let oversized = defs.len() > MAX_CIRCUITS;
        if !oversized {
            loop {
                let n = blocked.len();
                for d in defs {
                    if d.children
                        .iter()
                        .any(|child| blocked.contains(child.as_str()))
                    {
                        blocked.insert(&d.name);
                    }
                }
                if n == blocked.len() {
                    break;
                }
            }
        }
        defs.iter()
            .map(|d| {
                let reason = if blocked.contains(d.name.as_str()) {
                    Some("会形成循环引用")
                } else if oversized || self.child(&d.name).is_err() {
                    Some("需要 Logisim 兼容运行时")
                } else {
                    None
                };
                (d.name.as_str(), reason)
            })
            .collect()
    }

    pub(crate) fn check_child(&self, current: &str, name: &str) -> Result<()> {
        let (_, disabled) = self
            .choices(current)
            .into_iter()
            .find(|(n, _)| *n == name)
            .ok_or("找不到子电路")?;
        match disabled {
            Some(reason) => Err(reason.into()),
            None => Ok(()),
        }
    }
}

impl Symbol {
    pub(super) fn component(&self) -> Component {
        let mut spec = Component::new(Kind::Subcircuit(self.id), Offset::ZERO);
        spec.interface = self.interface.clone();
        spec
    }

    pub(super) fn bind(&self, spec: &mut Component) -> Vec<String> {
        spec.interface.ports.sort_by_key(|port| {
            let p = spec.facing.transform(port.offset);
            (p.x, p.y)
        });
        spec.interface
            .ports
            .iter()
            .map(|p| self.pins[&p.pin].clone())
            .collect()
    }
}
