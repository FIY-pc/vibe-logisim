//! Matched static views of both revisions. They never use the live
//! simulation, and only the desktop receives the images.
use super::{Context, Result, change::Delta};
use crate::documents::checks::timing::BoundSequence;
use crate::{Host, api::document::viewport_fit, documents::logic::detailed, external::CHANGED};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;
use vibe_circuit_document::{Document, Point, Revision};
use vibe_logisim_runtime::{Native, Viewport};

const UNAVAILABLE: &str = "无法完整绘制修改前后的电路，请检查当前文件与建议内容。";
const TOO_LARGE: &str = "改动超出了可完整预览的图面范围，请缩小范围。";

#[derive(Clone, Serialize)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pictures {
    before: String,
    after: String,
    before_areas: Vec<Area>,
    areas: Vec<Area>,
    pub width_before: usize,
    pub width_after: Vec<[i32; 2]>,
}

struct Layout {
    view: Viewport,
    ports: Vec<Point>,
    conflicts: Vec<[i32; 2]>,
    changed: BTreeSet<(i32, i32, i32, i32)>,
}

fn bounds(value: &Value) -> Result<(i32, i32, i32, i32)> {
    let number = |name: &str| {
        value[name]
            .as_i64()
            .and_then(|x| i32::try_from(x).ok())
            .ok_or(UNAVAILABLE)
    };
    let (x, y) = (number("x")?, number("y")?);
    Ok((
        x,
        y,
        x.checked_add(number("width")?).ok_or(UNAVAILABLE)?,
        y.checked_add(number("height")?).ok_or(UNAVAILABLE)?,
    ))
}

async fn layout(
    native: &mut Native,
    revision: &Revision,
    name: &str,
    delta: &Delta,
    sequence: Option<&BoundSequence<'_>>,
) -> Result<Layout> {
    let observation = native
        .observe(revision, name)
        .await
        .map_err(|_| UNAVAILABLE)?;
    let (view, complete) = viewport_fit(&observation);
    if !complete {
        return Err(TOO_LARGE);
    }
    // The part's anchor is often a port. Centering a fixed-size box
    // there can highlight another component on the next grid line.
    let mut changed = BTreeSet::new();
    for attr in &delta.attributes {
        let component = observation["focus"]["components"]
            .as_array()
            .ok_or(UNAVAILABLE)?
            .iter()
            .find(|part| {
                part["factoryName"] == attr.part
                    && part["location"]["x"] == attr.at.x
                    && part["location"]["y"] == attr.at.y
            })
            .ok_or(UNAVAILABLE)?;
        changed.insert(bounds(&component["bounds"])?);
        if attr.name == "label" && component["labelBounds"].is_object() {
            changed.insert(bounds(&component["labelBounds"])?);
        }
    }
    let conflicts = native
        .width_errors(revision, &[name.to_owned()])
        .await
        .map_err(|_| UNAVAILABLE)?
        .pop()
        .flatten()
        .ok_or(UNAVAILABLE)?;
    Ok(Layout {
        view,
        ports: sequence
            .map(|s| s.locations(&observation))
            .transpose()?
            .unwrap_or_default(),
        conflicts,
        changed,
    })
}

fn shared(a: Viewport, b: Viewport) -> Result<Viewport> {
    let side = |x: i32, w: u32, y: i32, h: u32| {
        let size =
            (i64::from(x) + i64::from(w)).max(i64::from(y) + i64::from(h)) - i64::from(x.min(y));
        if size > 8000 {
            return Err(TOO_LARGE);
        }
        Ok(size as u32)
    };
    Ok(detailed(Viewport {
        x: a.x.min(b.x),
        y: a.y.min(b.y),
        width: side(a.x, a.width, b.x, b.width)?,
        height: side(a.y, a.height, b.y, b.height)?,
        scale: 1.,
    }))
}

fn area(view: Viewport, a: Point, b: Point, pad: f64) -> Result<Area> {
    let axis = |u: i32, v: i32, start: i32, length: u32| {
        let left = f64::from(u.min(v)) - f64::from(start);
        let right = f64::from(u.max(v)) - f64::from(start);
        let side = f64::from(length);
        if left < 0. || right > side {
            return Err(TOO_LARGE);
        }
        let lo = (left - pad).max(0.);
        Ok((lo / side, ((right + pad).min(side) - lo) / side))
    };
    let (x, width) = axis(a.x, b.x, view.x, view.width)?;
    let (y, height) = axis(a.y, b.y, view.y, view.height)?;
    Ok(Area {
        x,
        y,
        width,
        height,
    })
}

/// Highlight the changed portion of a rerouted wire. The text lists all
/// original and replacement segments, but an extension by one grid step
/// should not cover the entire old path. Keep changed split points too.
fn wire_areas(view: Viewport, delta: &Delta) -> Result<Vec<Area>> {
    use std::collections::BTreeMap;
    // Axis and fixed coordinate -> position -> (coverage, endpoint count).
    let mut events: BTreeMap<_, BTreeMap<i32, (i32, i32)>> = BTreeMap::new();
    let mut areas = Vec::new();
    for (lines, sign) in [(&delta.removed, -1), (&delta.added, 1)] {
        for edge in lines {
            let (a, b) = (edge.from, edge.to);
            let (axis, lo, hi) = if a.x == b.x {
                ((true, a.x), a.y.min(b.y), a.y.max(b.y))
            } else if a.y == b.y {
                ((false, a.y), a.x.min(b.x), a.x.max(b.x))
            } else {
                areas.push(area(view, a, b, 6.)?);
                continue;
            };
            let positions = events.entry(axis).or_default();
            let left = positions.entry(lo).or_default();
            left.0 += sign;
            left.1 += sign;
            let right = positions.entry(hi).or_default();
            right.0 -= sign;
            right.1 += sign;
        }
    }
    for ((vertical, k), positions) in events {
        let point = |n| {
            if vertical {
                Point { x: k, y: n }
            } else {
                Point { x: n, y: k }
            }
        };
        let (mut start, mut coverage) = (0, 0);
        for (position, (change, endpoints)) in positions {
            if coverage != 0 {
                areas.push(area(view, point(start), point(position), 6.)?);
            } else if change == 0 && endpoints != 0 {
                areas.push(area(view, point(position), point(position), 6.)?);
            }
            coverage += change;
            start = position;
        }
    }
    Ok(areas)
}

pub(super) async fn render(
    host: &Host,
    ctx: &Context,
    candidate: &Document,
    delta: &Delta,
    targets: Option<(&BoundSequence<'_>, &BoundSequence<'_>)>,
) -> Result<(Pictures, Vec<(Point, Point)>)> {
    let name = &ctx.view.circuit;
    let original = ctx.doc.snapshot();
    let proposed = candidate.snapshot();
    let mut native = host.native.lock().await;
    if native.refresh_snapshot(&original).map_err(|_| CHANGED)? != ctx.dependencies.libraries {
        return Err(CHANGED);
    }
    let a = layout(&mut native, &original, name, delta, targets.map(|(a, _)| a)).await?;
    let b = layout(&mut native, &proposed, name, delta, targets.map(|(_, b)| b)).await?;
    if ctx.direct {
        // Keep native pin and width checks. Only the external proposal UI
        // consumes the pair of raster previews.
        return Ok((
            Pictures {
                before: String::new(),
                after: String::new(),
                before_areas: Vec::new(),
                areas: Vec::new(),
                width_before: a.conflicts.len(),
                width_after: b.conflicts,
            },
            a.ports.into_iter().zip(b.ports).collect(),
        ));
    }
    let view = shared(a.view, b.view)?;
    let wires = wire_areas(view, delta)?;
    let marks = |layout: &Layout| -> Result<Vec<Area>> {
        let mut areas = wires.clone();
        for &(x, y, right, bottom) in &layout.changed {
            areas.push(area(
                view,
                Point { x, y },
                Point {
                    x: right,
                    y: bottom,
                },
                3.,
            )?);
        }
        Ok(areas)
    };
    let before_areas = marks(&a)?;
    let areas = marks(&b)?;
    let before = native
        .render(&original, name, view)
        .await
        .map_err(|_| UNAVAILABLE)?;
    let after = native
        .render(&proposed, name, view)
        .await
        .map_err(|_| UNAVAILABLE)?;
    Ok((
        Pictures {
            before,
            after,
            before_areas,
            areas,
            width_before: a.conflicts.len(),
            width_after: b.conflicts,
        },
        a.ports.into_iter().zip(b.ports).collect(),
    ))
}

#[test]
fn marks_the_gap_and_the_new_junction_instead_of_the_whole_wire() {
    use super::change::Segment;
    let view = Viewport {
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        scale: 1.,
    };
    let edge = |x, end| Segment {
        from: Point { x, y: 100 },
        to: Point { x: end, y: 100 },
    };
    let delta = Delta {
        removed: vec![edge(170, 100)],
        added: vec![edge(100, 180)],
        ..Default::default()
    };
    let marks = wire_areas(view, &delta).unwrap();
    assert_eq!(marks.len(), 1);
    assert_eq!((marks[0].x, marks[0].width), (164. / 400., 22. / 400.));
    let split = Delta {
        removed: vec![edge(100, 180)],
        added: vec![edge(100, 140), edge(140, 180)],
        ..Default::default()
    };
    let marks = wire_areas(view, &split).unwrap();
    assert_eq!(marks.len(), 1);
    assert_eq!((marks[0].x, marks[0].width), (134. / 400., 12. / 400.));
}
