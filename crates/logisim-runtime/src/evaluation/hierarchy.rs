//! Every instance gets a private bit namespace. Cross a boundary through
//! directed pin buffers, never by merging parent and child electrical nets.
//! Port order comes from the loaded appearance, including rotations.
use super::{
    Result,
    model::{End, Netlist},
};
use logisim_core::{Component, Gate, Kind, Point};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Element<'a> {
    pub name: &'a str,
    pub link: bool,
    pub component: Component,
    pub ends: Vec<End>,
}

pub(super) type PortNets = BTreeMap<String, Vec<Vec<u32>>>;

#[derive(Default)]
pub(crate) struct Instance {
    pub name: String,
    // Input pin id in this view -> port index of this instance in its parent.
    pub parent_ports: BTreeMap<String, usize>,
    pub(super) ports: PortNets,
}

#[derive(Default)]
pub(super) struct Expanded<'a> {
    pub elements: Vec<Element<'a>>,
    // Native (component id, port index) on the selected sheet. Preserve
    // native order even when logisim-core uses different terminal roles.
    pub ports: PortNets,
    // Only a live run can navigate, so isolated calculations skip this map.
    pub views: BTreeMap<Vec<String>, Instance>,
    // Only components on the selected sheet can receive a trace program.
    pub roms: BTreeMap<String, usize>,
}

#[derive(Default)]
struct Expansion<'a> {
    stack: BTreeSet<&'a str>,
    path: Option<Vec<String>>,
    instances: usize,
    parts: usize,
    bits: usize,
    next_net: u32,
    result: Expanded<'a>,
}

impl Expanded<'_> {
    pub(super) fn position(&self) -> Point {
        Point::new((self.elements.len() as i32 + 1) * 1024, 0)
    }
}

impl Netlist {
    pub fn expand(&self, root: &str) -> Result<Expanded<'_>> {
        self.expand_views(root, false)
    }

    pub fn expand_views(&self, root: &str, live: bool) -> Result<Expanded<'_>> {
        let mut expansion = Expansion {
            path: live.then(Vec::new),
            ..Default::default()
        };
        expansion.instantiate(self, root, BTreeMap::new())?;
        if expansion.result.elements.len() > 8192 {
            return Err("展开后的元件数超出加速范围".into());
        }
        Ok(expansion.result)
    }
}

impl<'a> Expansion<'a> {
    fn instantiate(
        &mut self,
        netlist: &'a Netlist,
        name: &str,
        mut parent: BTreeMap<String, (usize, End)>,
    ) -> Result<()> {
        let (name, parts) = netlist.circuits.get_key_value(name).ok_or("找不到子电路")?;
        let root = self.stack.is_empty();
        if !self.stack.insert(name) {
            return Err("子电路递归引用".into());
        }
        self.instances += 1;
        self.parts += parts.len();
        if self.stack.len() > 32 || self.instances > 1024 || self.parts > 8192 {
            return Err("电路层级或元件数超出加速范围".into());
        }
        // A package's spare terminals are private only when they share no
        // bit with another terminal (including probes and other gates).
        let mut shared = BTreeSet::new();
        const TTL: &str = "com.cburch.logisim.std.ttl.";
        if parts.iter().any(|part| part.factory.starts_with(TTL)) {
            let mut seen = BTreeSet::new();
            for &bit in parts.iter().flat_map(|p| &p.ends).flat_map(|end| &end.bits) {
                if !seen.insert(bit) {
                    shared.insert(bit);
                }
            }
        }
        let mut view = (!root && self.path.is_some()).then(|| Instance {
            name: name.clone(),
            ..Instance::default()
        });
        let mut nets = BTreeMap::new();
        for part in parts {
            self.bits += part.ends.iter().map(|end| end.bits.len()).sum::<usize>();
            if self.bits > 65_536 {
                return Err("电路位数超出加速范围".into());
            }
            let mut ends = part.ends.clone();
            for net in ends.iter_mut().flat_map(|e| &mut e.bits) {
                *net = *nets.entry(*net).or_insert_with(|| {
                    self.next_net += 1;
                    self.next_net
                });
            }
            // Record the loaded port order before converting an instance
            // pin into a directional buffer or reordering a gate.
            let port_nets = || ends.iter().map(|e| e.bits.clone()).collect();
            if root {
                self.result.ports.insert(part.id.clone(), port_nets());
            } else if let Some(view) = &mut view {
                view.ports.insert(part.id.clone(), port_nets());
            }
            if let Some(child) = &part.child {
                let mut binding = BTreeMap::new();
                for (index, mut end) in ends.into_iter().enumerate() {
                    let pin = end.pin.take().ok_or("缺少子电路引脚")?;
                    if binding.insert(pin, (index, end)).is_some() {
                        return Err("子电路引脚重复".into());
                    }
                }
                if let Some(path) = &mut self.path {
                    path.push(part.id.clone());
                }
                self.instantiate(netlist, child, binding)?;
                if let Some(path) = &mut self.path {
                    path.pop();
                }
                continue;
            }
            if part.factory.starts_with(TTL) {
                self.result
                    .package(part, &ends, &shared, &mut self.next_net)?;
                continue;
            }
            let position = self.result.position();
            let Some(mut component) = part.component(position)? else {
                continue;
            };
            let link = component.kind == Kind::Pin && !root;
            if link {
                let (index, outer) = parent.remove(&part.id).ok_or("未能匹配子电路引脚")?;
                if ends.len() != 1 || ends[0].bits.len() != outer.bits.len() {
                    return Err("子电路引脚位宽不一致".into());
                }
                if component.output {
                    ends.insert(0, outer);
                } else {
                    // An initially unknown parent wire can exercise a pull
                    // before the first parent value arrives. Even a brief
                    // pulse on a child preset changes subsequent samples.
                    if part.attr("pull").is_some_and(|pull| pull != "none") {
                        return Err("子电路输入带上拉或下拉，需要原版初始化".into());
                    }
                    if let Some(view) = &mut view {
                        view.parent_ports.insert(part.id.clone(), index);
                    }
                    ends.push(outer);
                }
                let mut link = Component::new(Kind::Gate(Gate::Buffer), position);
                link.bits = component.bits;
                component = link;
            } else {
                part.order(&component, &mut ends)?;
            }
            if root && component.kind == Kind::Rom {
                self.result
                    .roms
                    .insert(part.id.clone(), self.result.elements.len());
            }
            self.result.elements.push(Element {
                name: &part.name,
                link,
                component,
                ends,
            });
        }
        if !parent.is_empty() {
            return Err("子电路引脚数量不一致".into());
        }
        if let (Some(path), Some(view)) = (&self.path, view)
            && self.result.views.insert(path.clone(), view).is_some()
        {
            return Err("子电路实例路径重复".into());
        }
        self.stack.remove(name.as_str());
        Ok(())
    }
}
