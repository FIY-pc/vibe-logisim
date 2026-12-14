//! Keep the synthesizer's netlist. Keep the rails for fanout and shared gates.
//! In an existing sheet, lay each tree out from the fixed output inward.
//! No old wire or component is moved to make room.
use super::{binding::Board, invalid};
use crate::{Result, documents::interfaces::routing::Bounds};
use logisim_core::{Circuit, Component, Kind, Point as Site};
use std::collections::{BTreeMap, BTreeSet};
use vibe_circuit_document::{Edit, Point};

#[derive(Default)]
pub(super) struct Plan {
    pub edits: Vec<Edit>,
    /// Electrical obligations at native terminals, independent of the routes.
    pub links: Vec<(Point, Point)>,
    pub gates: usize,
    pub tunnels: usize,
}
fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}
impl Plan {
    fn join(&mut self, a: Point, b: Point) {
        self.links.push((a, b));
        if a != b {
            self.edits.push(Edit::Wire { points: vec![a, b] });
        }
    }
    fn part(&mut self, board: &Board, c: &Component, at: Point) -> Result<()> {
        let mut attr = BTreeMap::new();
        let (name, lib) = match c.kind {
            Kind::Pin => {
                attr.insert("label".into(), c.label.clone());
                attr.insert("output".into(), c.output.to_string());
                attr.insert(
                    "facing".into(),
                    if c.output { "west" } else { "east" }.into(),
                );
                attr.insert("tristate".into(), "false".into());
                ("Pin", &board.wiring)
            }
            Kind::Constant => {
                attr.insert("value".into(), format!("0x{:x}", c.constant));
                ("Constant", &board.wiring)
            }
            Kind::Gate(g) => {
                self.gates += 1;
                attr.insert("size".into(), c.gate_width().to_string());
                if !g.unary() {
                    attr.insert("inputs".into(), c.input_count().to_string());
                }
                if c.gate_options.xor_odd {
                    attr.insert("xor".into(), "odd".into());
                }
                (g.name(), board.gates.as_ref().ok_or_else(|| invalid("这次生成需要逻辑门。请先在元件面板中搜索 Gates，添加逻辑门元件库后重试。"))?)
            }
            _ => return Err(invalid("综合结果包含无法映射的元件。")),
        };
        self.edits.push(Edit::Place {
            name: name.into(),
            library: Some(lib.clone()),
            location: at,
            attributes: attr,
        });
        Ok(())
    }
    fn tunnel(&mut self, board: &Board, name: &str, at: Point, facing: &str) {
        self.tunnels += 1;
        self.edits.push(Edit::Place {
            name: "Tunnel".into(),
            library: Some(board.wiring.clone()),
            location: at,
            attributes: BTreeMap::from([
                ("label".into(), name.into()),
                ("facing".into(), facing.into()),
            ]),
        });
    }
}

/// The core normalises *generated* wires at fanout points. Following only
/// shared endpoints preserves the distinction between crossings and taps.
fn drivers(circuit: &Circuit) -> Result<BTreeMap<Site, &Component>> {
    let mut edges = BTreeMap::<_, Vec<_>>::new();
    for w in &circuit.wires {
        edges.entry(w.a).or_default().push(w.b);
        edges.entry(w.b).or_default().push(w.a);
    }
    let mut sources = BTreeMap::new();
    for part in &circuit.components {
        if part.kind == Kind::Pin && part.output {
            continue;
        }
        let mut walk = vec![part.position];
        while let Some(p) = walk.pop() {
            if let Some(other) = sources.insert(p, part) {
                if other.id != part.id {
                    return Err(invalid("综合结果中有多路驱动。"));
                }
                continue;
            }
            if let Some(ends) = edges.get(&p) {
                walk.extend(ends);
            }
        }
    }
    Ok(sources)
}
fn source<'a>(net: &BTreeMap<Site, &'a Component>, p: Site) -> Result<&'a Component> {
    net.get(&p)
        .copied()
        .ok_or_else(|| invalid("综合结果中有未连接的输入。"))
}

#[derive(Clone, Copy)]
struct Rect(i32, i32, i32, i32);
impl Rect {
    fn bounds(b: &Bounds) -> Self {
        Self(b.x, b.y, b.x + b.width, b.y + b.height)
    }
    fn line(a: Point, b: Point) -> Self {
        Self(a.x.min(b.x), a.y.min(b.y), a.x.max(b.x), a.y.max(b.y))
    }
    fn hits(self, r: Self) -> bool {
        self.0 <= r.2 && self.2 >= r.0 && self.1 <= r.3 && self.3 >= r.1
    }
}
pub(super) fn label_width(s: &str) -> i32 {
    14 + s
        .chars()
        .map(|c| {
            if c.is_ascii() && !matches!(c, 'W' | 'M' | 'm' | 'w') {
                10
            } else {
                14
            }
        })
        .sum::<i32>()
}
const INPUT_COLUMN: i32 = 80;

struct Tree<'a> {
    part: &'a Component,
    branches: Vec<(i32, Self)>,
    height: i32,
    width: i32,
    gap: i32,
    stagger: i32,
}
impl<'a> Tree<'a> {
    fn build(
        part: &'a Component,
        net: &BTreeMap<Site, &'a Component>,
        budget: &mut usize,
        standalone: bool,
    ) -> Result<Self> {
        *budget = budget
            .checked_sub(1)
            .ok_or_else(|| invalid("综合结构过大或包含反馈。"))?;
        let mut branches = Vec::new();
        let mut width = if part.kind == Kind::Pin {
            label_width(&part.label)
        } else {
            24
        };
        let mut height = 0;
        let mut gap = 60;
        let mut stagger = 0;
        if let Kind::Gate(_) = part.kind {
            let ports = part.ports();
            gap = gap.max(40 + 10 * (part.input_count() as i32 / 2));
            for port in &ports[1..] {
                let child = Self::build(source(net, *port)?, net, budget, standalone)?;
                width = width.max(part.gate_depth() + gap + child.width);
                branches.push((height + child.height / 2, child));
                height += branches.last().unwrap().1.height;
            }
            // The two gate ports are 20 units apart. A native tunnel is
            // taller than that. Stagger short labels, fan long ones out.
            if !standalone
                && branches.len() == 2
                && branches
                    .iter()
                    .all(|(_, b)| b.branches.is_empty() && b.width <= 64)
            {
                gap = 40;
                stagger = (branches[1].1.width + 9) / 10 * 10;
                width = part.gate_depth() + gap + stagger + branches[0].1.width;
                height = 40;
                branches[0].0 = 10;
                branches[1].0 = 30;
            }
            for (offset, _) in &mut branches {
                *offset -= height / 2;
            }
        }
        Ok(Self {
            part,
            branches,
            width,
            height: height.max(if standalone { 60 } else { 40 }),
            gap,
            stagger,
        })
    }
    // Every input must occur exactly once, in its original top-to-bottom
    // order. Otherwise a tree would duplicate pins or change the interface.
    fn ordered_leaves(&self, inputs: &mut impl Iterator<Item = Site>) -> bool {
        if self.branches.is_empty() {
            return self.part.kind == Kind::Pin && inputs.next() == Some(self.part.position);
        }
        self.branches.iter().all(|(_, b)| b.ordered_leaves(inputs))
    }
    fn draw(&self, board: &Board, plan: &mut Plan, at: Point) -> Result<()> {
        if self.part.kind == Kind::Pin && !board.read.blank {
            let name = &self.part.label;
            let src = board
                .tunnels
                .get(name)
                .or_else(|| board.pins.get(name))
                .ok_or_else(|| invalid("输入已改变，请重新预览。"))?;
            plan.tunnel(board, name, at, "east");
            plan.links.push((src.at, at));
            return Ok(());
        }
        plan.part(board, self.part, at)?;
        let ports = self.part.local_ports();
        for (i, (offset, branch)) in self.branches.iter().enumerate() {
            let to = point(at.x + ports[i + 1].x, at.y + ports[i + 1].y);
            let x = if board.read.blank && branch.part.kind == Kind::Pin {
                INPUT_COLUMN
            } else {
                to.x - self.gap - if i == 0 { self.stagger } else { 0 }
            };
            let from = point(x, at.y + offset);
            branch.draw(board, plan, from)?;
            if from.y == to.y {
                plan.join(from, to);
                continue;
            }
            let channel = if from.y < to.y {
                i
            } else {
                self.branches.len() - 1 - i
            };
            let elbow = to.x - 20 - 10 * channel as i32;
            plan.links.push((from, to));
            plan.edits.push(Edit::Wire {
                points: vec![from, point(elbow, from.y), point(elbow, to.y), to],
            });
        }
        Ok(())
    }
}

/// Attach a named tap in a free direction at an existing terminal. Never
/// split an existing segment, including at a crossing.
fn tap(
    board: &Board,
    plan: &mut Plan,
    busy: &mut Vec<Rect>,
    name: &str,
    output: bool,
) -> Result<Point> {
    let pin = &board.pins[name];
    // Prefer the named pin. When it is packed against another label or an
    // existing wire, an endpoint on the very same bit net is also safe.
    // Never create a junction in the middle of a retained segment.
    let alternatives = board
        .pins
        .values()
        .filter(|other| !output && other.id != pin.id && other.net == pin.net);
    for endpoint in std::iter::once(pin).chain(alternatives) {
        if let Some(tip) = attach(board, plan, busy, name, endpoint) {
            if endpoint.id != pin.id {
                plan.links.push((pin.at, tip));
            }
            return Ok(tip);
        }
    }
    if !output && let Some(tip) = side_tap(board, plan, busy, name, pin) {
        return Ok(tip);
    }
    Err(invalid(if output {
        format!("请给空输出「{name}」旁留出放置隧道的空间，或分批生成。")
    } else {
        format!("请给信号「{name}」旁留出放置隧道的空间，或先手动接上同名隧道。")
    }))
}

/// A driven pin can have its only axial exit occupied by a retained
/// wire. Leave *at the terminal* and turn into the gap between rows.
/// Never split or route over the old conductor to take this branch.
fn side_tap(
    board: &Board,
    plan: &mut Plan,
    busy: &mut Vec<Rect>,
    name: &str,
    pin: &super::binding::Terminal,
) -> Option<Point> {
    let dx = match pin.facing.as_str() {
        "west" => 1,
        "east" => -1,
        _ => return None,
    };
    let at = pin.at;
    let parts = &board.scene.components;
    let own = parts.iter().position(|c| c.id == pin.id)?;
    let body = Rect::bounds(&parts[own].bounds);
    if at.x != body.0 && at.x != body.2 {
        return None;
    }
    // The initial obstacles in plan() are bodies, then pin labels.
    // Only a wire may enter the two pixels of vertical rendering bleed
    // outside the font box (ExactRuntimeObserver.pinLabelBounds).
    let labels =
        parts.len()..parts.len() + parts.iter().filter(|c| c.label_bounds.is_some()).count();
    let width = label_width(name);
    for dy in [20, -20, 30, -30, 40, -40, 50, -50, 60, -60] {
        let bend = point(at.x, at.y + dy);
        let stem = Rect::line(point(at.x, at.y + dy.signum() * 3), bend);
        for length in (30..=180).step_by(10) {
            let tip = point(at.x + dx * length, bend.y);
            let far = tip.x + dx * width;
            let area = Rect(tip.x.min(far), tip.y - 12, tip.x.max(far), tip.y + 12);
            if area.0 < 0 || area.1 < 0 {
                continue;
            }
            let lead = Rect::line(bend, tip);
            if busy.iter().enumerate().any(|(i, &r)| {
                let obstacle = if labels.contains(&i) {
                    Rect(r.0, r.1 + 2, r.2, r.3 - 2)
                } else {
                    r
                };
                area.hits(r) || lead.hits(obstacle) || (i != own && stem.hits(obstacle))
            }) {
                continue;
            }
            plan.tunnel(board, name, tip, if dx > 0 { "west" } else { "east" });
            plan.links.push((at, tip));
            plan.edits.push(Edit::Wire {
                points: vec![at, bend, tip],
            });
            busy.extend([area, stem, lead]);
            return Some(tip);
        }
    }
    None
}

fn attach(
    board: &Board,
    plan: &mut Plan,
    busy: &mut Vec<Rect>,
    name: &str,
    pin: &super::binding::Terminal,
) -> Option<Point> {
    let at = pin.at;
    let w = label_width(name);
    let mut directions = [
        ("east", 1, 0, "west"),
        ("west", -1, 0, "east"),
        ("south", 0, 1, "north"),
        ("north", 0, -1, "south"),
    ];
    directions.sort_by_key(|(f, _, _, _)| *f != pin.facing);
    let own = board.scene.components.iter().position(|c| c.id == pin.id);
    let body = own.map(|i| Rect::bounds(&board.scene.components[i].bounds));
    for (_, dx, dy, facing) in directions {
        // A long label may extend past the usual tap. Keep a straight
        // lead and move the tunnel beyond it rather than crossing text.
        for distance in (30..=230).step_by(10) {
            let tip = point(at.x + dx * distance, at.y + dy * distance);
            let far = point(tip.x + dx * w, tip.y + dy * 30);
            let area = if dx == 0 {
                Rect(
                    at.x - w / 2,
                    tip.y.min(far.y),
                    at.x + w / 2,
                    tip.y.max(far.y),
                )
            } else {
                Rect(far.x.min(tip.x), tip.y - 12, far.x.max(tip.x), tip.y + 12)
            };
            let stem = Rect::line(point(at.x + dx * 3, at.y + dy * 3), tip);
            if area.0 < 0
                || area.1 < 0
                || busy
                    .iter()
                    .enumerate()
                    .any(|(i, r)| area.hits(*r) || (Some(i) != own && stem.hits(*r)))
                || body.is_some_and(|b| {
                    stem.hits(b)
                        && (if dx == 0 {
                            at.x > b.0 && at.x < b.2
                        } else {
                            at.y > b.1 && at.y < b.3
                        })
                })
            {
                continue;
            }
            plan.tunnel(board, name, tip, facing);
            plan.join(at, tip);
            busy.extend([area, stem]);
            return Some(tip);
        }
    }
    // Long labels on opposing pins can leave a free lane between
    // adjacent rows while filling every straight route. Try a short
    // orthogonal lead in that lane before asking the user for more room.
    // Keep the first segment on the facing side of the original terminal.
    let (dx, facing) = match pin.facing.as_str() {
        "east" => (1, "west"),
        "west" => (-1, "east"),
        _ => return None,
    };
    for shift in [30, 40, 50, 60, 80, 100, 120] {
        for dy in [-shift, shift] {
            for length in (20..=260).step_by(10) {
                let a = point(at.x + dx * length, at.y);
                let b = point(a.x, at.y + dy);
                let tip = point(b.x + 20 * dx, b.y);
                let far = tip.x + w * dx;
                let area = Rect(tip.x.min(far), tip.y - 12, tip.x.max(far), tip.y + 12);
                if area.0 < 0 || area.1 < 0 {
                    continue;
                }
                let start = Rect::line(point(at.x + dx * 3, at.y), a);
                let turn = Rect::line(a, b);
                let lead = Rect::line(b, tip);
                if busy
                    .iter()
                    .any(|r| start.hits(*r) || turn.hits(*r) || lead.hits(*r) || area.hits(*r))
                {
                    continue;
                }
                plan.tunnel(board, name, tip, facing);
                plan.links.push((at, tip));
                plan.edits.push(Edit::Wire {
                    points: vec![at, a, b, tip],
                });
                busy.extend([area, start, turn, lead]);
                return Some(tip);
            }
        }
    }
    None
}

/// A single expression tree with no fanout needs no distribution rails.
/// Only use this compact layout when the same pins fit in a single column.
fn standalone_tree<'a>(
    circuit: &'a Circuit,
    net: &BTreeMap<Site, &'a Component>,
) -> Option<(Tree<'a>, &'a Component)> {
    let mut outputs = circuit
        .components
        .iter()
        .filter(|c| c.kind == Kind::Pin && c.output);
    let out = outputs.next()?;
    if outputs.next().is_some()
        || circuit
            .components
            .iter()
            .any(|c| c.kind == Kind::Pin && label_width(&c.label) > 90)
    {
        return None;
    }
    let root = net.get(&out.position)?;
    if !matches!(root.kind, Kind::Gate(_)) {
        return None;
    }
    let mut budget = circuit.components.len() - 1;
    let tree = Tree::build(root, net, &mut budget, true).ok()?;
    let mut inputs: Vec<_> = circuit
        .components
        .iter()
        .filter(|c| c.kind == Kind::Pin && !c.output)
        .map(|c| c.position)
        .collect();
    inputs.sort_by_key(|p| p.y);
    let mut inputs = inputs.into_iter();
    (budget == 0 && tree.ordered_leaves(&mut inputs) && inputs.next().is_none())
        .then_some((tree, out))
}

/// On an empty sheet the generator puts input and output pins in two
/// outer columns. Extend their straight leads if half a label would reach
/// a vertical rail or gate. Moving the whole block would not fix this.
fn pin_gutter(circuit: &Circuit, output: bool) -> Option<(i32, i32)> {
    let pins = || {
        circuit
            .components
            .iter()
            .filter(|c| c.kind == Kind::Pin && c.output == output)
    };
    let edge = pins().next()?.position.x;
    let width = pins().map(|c| label_width(&c.label)).max()?;
    let gap = circuit
        .wires
        .iter()
        .flat_map(|w| [w.a.x, w.b.x])
        .chain(circuit.components.iter().map(|c| c.position.x))
        .map(|x| if output { edge - x } else { x - edge })
        .filter(|&distance| distance > 0)
        .min()?;
    let extra = ((width / 2 + 32 - gap).max(0) + 9) / 10 * 10;
    Some((edge, extra))
}

/// Preserve the synthesizer's fanout, including tied NAND inputs and shared
/// nodes in XOR. On an existing sheet the rails terminate in named tunnels
/// attached to the original pins. Nothing is inferred from old crossings.
fn draw_block(
    board: &Board,
    circuit: &Circuit,
    net: &BTreeMap<Site, &Component>,
    plan: &mut Plan,
    busy: &mut Vec<Rect>,
    shared: &BTreeSet<String>,
) -> Result<()> {
    let mut offset = point(0, 0);
    let mut input_gap = None;
    let mut output_gap = None;
    if board.read.blank {
        input_gap = pin_gutter(circuit, false);
        output_gap = pin_gutter(circuit, true);
        let width = shared.iter().map(|n| label_width(n)).max().unwrap_or(0);
        let input_label = circuit
            .components
            .iter()
            .filter(|p| p.kind == Kind::Pin && !p.output)
            .map(|p| label_width(&p.label) / 2 + 16)
            .max()
            .unwrap_or(0);
        offset.x = ((width.max(input_label) - 60).max(0) + 9) / 10 * 10;
    } else {
        for pin in circuit.components.iter().filter(|p| p.kind == Kind::Pin) {
            if pin.output {
                if board.tunnels.contains_key(&pin.label) {
                    return Err(invalid("目标名称已有同名隧道，请检查接线。"));
                }
                tap(board, plan, busy, &pin.label, true)?;
            } else {
                offset.x = offset.x.max((label_width(&pin.label) + 9) / 10 * 10);
            }
        }
        offset.y = (busy.iter().map(|b| b.3).max().unwrap_or(0).max(0) + 9) / 10 * 10;
    }
    let native = |p: Site| {
        let mut x = p.x + offset.x;
        if let Some((edge, extra)) = input_gap
            && p.x > edge
        {
            x += extra;
        }
        if let Some((edge, extra)) = output_gap
            && p.x >= edge
        {
            x += extra;
        }
        point(x, p.y + offset.y)
    };
    for part in &circuit.components {
        let at = native(part.position);
        if board.read.blank && part.kind == Kind::Pin && shared.contains(&part.label) {
            // A shared operand is a reference to the output on this very
            // sheet. Only that output (not a second input pin) is public.
            if part.output {
                plan.part(board, part, at)?;
                let tap = point(at.x, at.y + 30);
                plan.tunnel(board, &part.label, tap, "north");
                plan.join(at, tap);
            } else {
                let driver = circuit
                    .components
                    .iter()
                    .find(|c| c.kind == Kind::Pin && c.output && c.label == part.label)
                    .ok_or_else(|| invalid("找不到共用信号的输出引脚。"))?;
                plan.tunnel(board, &part.label, at, "east");
                plan.links.push((native(driver.position), at));
            }
        } else if part.kind == Kind::Pin && !board.read.blank {
            if !part.output
                && !circuit
                    .wires
                    .iter()
                    .any(|w| w.a == part.position || w.b == part.position)
            {
                continue; // A free truth-table dimension may disappear during minimisation.
            }
            plan.tunnel(
                board,
                &part.label,
                at,
                if part.output { "west" } else { "east" },
            );
            let end = board
                .tunnels
                .get(&part.label)
                .or_else(|| board.pins.get(&part.label))
                .ok_or_else(|| invalid("连接端已改变，请重新预览。"))?;
            plan.links.push((end.at, at));
        } else {
            plan.part(board, part, at)?;
        }
        let skip_driver = usize::from(part.kind != Kind::Pin || !part.output);
        for port in part.ports().into_iter().skip(skip_driver) {
            plan.links
                .push((native(source(net, port)?.position), native(port)));
        }
    }
    for w in &circuit.wires {
        plan.edits.push(Edit::Wire {
            points: vec![native(w.a), native(w.b)],
        });
    }
    Ok(())
}

pub(super) fn plan(
    board: &Board,
    circuit: &Circuit,
    nand_only: bool,
    shared: &BTreeSet<String>,
) -> Result<Plan> {
    let mut plan = Plan::default();
    let net = drivers(circuit)?;
    let mut busy: Vec<_> = board
        .scene
        .components
        .iter()
        .map(|c| Rect::bounds(&c.bounds))
        .chain(
            board
                .scene
                .components
                .iter()
                .filter_map(|c| c.label_bounds.as_ref().map(Rect::bounds)),
        )
        .chain(board.scene.wires.iter().map(|w| Rect::line(w.from, w.to)))
        .collect();
    if board.read.blank {
        if !nand_only
            && shared.is_empty()
            && let Some((tree, out)) = standalone_tree(circuit, &net)
        {
            let at = point(
                INPUT_COLUMN + (tree.width + 9) / 10 * 10,
                60 + tree.height / 2,
            );
            tree.draw(board, &mut plan, at)?;
            let end = point(at.x + 90, at.y);
            plan.join(at, end);
            plan.part(board, out, end)?;
            return Ok(plan);
        }
        draw_block(board, circuit, &net, &mut plan, &mut busy, shared)?;
        return Ok(plan);
    }
    let mut used = BTreeSet::new();
    for wire in &circuit.wires {
        let part = source(&net, wire.a)?;
        if part.kind == Kind::Pin
            && !shared.contains(&part.label)
            && !board.tunnels.contains_key(&part.label)
            && used.insert(&part.label)
        {
            tap(board, &mut plan, &mut busy, &part.label, false)?;
        }
    }
    if nand_only {
        draw_block(board, circuit, &net, &mut plan, &mut busy, shared)?;
        return Ok(plan);
    }
    let mut budget = 512;
    let outputs: Vec<_> = circuit
        .components
        .iter()
        .filter(|c| c.kind == Kind::Pin && c.output)
        .collect();
    // A tall tree cannot consume the only possible exit of its neighbour.
    // Account for yet-unplaced output tunnels before placing a direct tree.
    for (index, out) in outputs.iter().enumerate() {
        let target = &board.pins[&out.label];
        let p = target.at;
        if p.x % 10 != 0 || p.y % 10 != 0 {
            return Err(invalid(format!(
                "输出「{}」未对齐 10 单位网格。",
                out.label
            )));
        }
        let tree = Tree::build(source(&net, out.position)?, &net, &mut budget, false)?;
        let h = tree.height / 2;
        let direct = [50, 40, 30, 20]
            .into_iter()
            .chain((60..=240).step_by(10))
            .find_map(|distance| {
                let area = Rect(p.x - distance - tree.width, p.y - h, p.x - 1, p.y + h);
                let tree_area = Rect(area.0, area.1, p.x - distance + 1, area.3);
                let lead = Rect(p.x - distance, p.y, p.x - 1, p.y);
                (target.facing == "west"
                    && area.0 >= 0
                    && area.1 >= 0
                    && !busy.iter().any(|b| tree_area.hits(*b) || lead.hits(*b))
                    && !outputs[index + 1..].iter().any(|other| {
                        let pin = &board.pins[&other.label];
                        let p = pin.at;
                        let w = 30 + label_width(&other.label);
                        let outlet = match pin.facing.as_str() {
                            "east" => Rect(p.x, p.y - 12, p.x + w, p.y + 12),
                            "north" => Rect(p.x - w / 2, p.y - 60, p.x + w / 2, p.y),
                            "south" => Rect(p.x - w / 2, p.y, p.x + w / 2, p.y + 60),
                            _ => Rect(p.x - w, p.y - 12, p.x, p.y + 12),
                        };
                        area.hits(outlet)
                    }))
                .then_some((point(p.x - distance, p.y), area))
            });
        let direct = direct.filter(|(_, area)| {
            busy.push(*area);
            if shared.contains(&out.label)
                && tap(board, &mut plan, &mut busy, &out.label, true).is_err()
            {
                // No free side for a reference next to this output. The
                // separate row below already includes a named connection.
                busy.pop();
                return false;
            }
            true
        });
        if let Some((at, _)) = direct {
            tree.draw(board, &mut plan, at)?;
            plan.join(at, p);
        } else {
            if board.tunnels.contains_key(&out.label) {
                return Err(invalid("目标名称已有同名隧道，请检查接线。"));
            }
            let tip = tap(board, &mut plan, &mut busy, &out.label, true)?;
            let bottom = busy.iter().map(|b| b.3).max().unwrap_or(0);
            let at = point(
                ((tree.width + 69) / 10 * 10).max(220),
                (bottom + 59) / 10 * 10 + h,
            );
            tree.draw(board, &mut plan, at)?;
            let send = point(at.x + 40, at.y);
            plan.tunnel(board, &out.label, send, "west");
            plan.join(at, send);
            plan.links.push((send, tip));
            busy.push(Rect(
                at.x - tree.width,
                at.y - h,
                send.x + label_width(&out.label),
                at.y + h,
            ));
        }
    }
    Ok(plan)
}
