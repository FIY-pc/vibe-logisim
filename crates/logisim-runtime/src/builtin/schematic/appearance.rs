//! Custom chip drawings use a small set of inert shapes. Rebuild them from
//! bounded numeric values. Never copy arbitrary XML into the output.
use super::{
    Result,
    ops::color,
    scene::{BLACK, Ink, Scene, WHITE},
    signal,
};
use crate::{builtin::nets::Terminals, evaluation::clocked::Appearance};
use tiny_skia::{PathBuilder, Rect, Transform};
use vibe_circuit_document::{Component, Point};
use xmltree::Element;

pub(super) fn terminals(face: &Appearance, at: Point) -> Terminals<'_> {
    Terminals {
        tunnel: None,
        ports: face
            .pins
            .iter()
            .map(|(_, p, b)| ([p.x + at.x, p.y + at.y], Some(*b)))
            .collect(),
    }
}

const BAD: &str =
    "Unsupported custom chip drawing. Use picture() with Logisim-ITA for this symbol.";

fn number(value: &str) -> Result<i32> {
    value
        .parse::<i32>()
        .ok()
        .filter(|v| v.unsigned_abs() <= 1_000_000)
        .ok_or_else(|| BAD.into())
}

fn shape(scene: &mut Scene, node: &Element) -> Result<()> {
    let get = |key: &str| node.attributes.get(key).map(String::as_str);
    let attr = |key: &str| number(get(key).ok_or(BAD)?);
    let paint = |key: &str, default: Option<Ink>| -> Result<Option<Ink>> {
        Ok(match get(key) {
            None => default,
            Some("none") => None,
            Some("black") => Some(BLACK),
            Some("white") => Some(WHITE),
            Some(raw) => Some(color(raw).map_err(|_| BAD)?),
        })
    };
    if node.namespace.is_some() || get("transform").is_some() {
        return Err(BAD.into());
    }
    if node.name == "text" {
        let center = match get("text-anchor").unwrap_or("start") {
            "middle" => true,
            "start" => false,
            _ => return Err(BAD.into()),
        };
        let size = number(get("font-size").unwrap_or("12"))?;
        if !(1..=256).contains(&size) {
            return Err(BAD.into());
        }
        if let Some(fill) = paint("fill", Some(BLACK))? {
            scene.text(
                &node.get_text().unwrap_or_default(),
                [attr("x")?, attr("y")?],
                size,
                fill,
                center,
                None,
            )?;
        }
        return Ok(());
    }
    let path = match node.name.as_str() {
        "rect" | "ellipse" => {
            let bounds = Rect::from_xywh(
                attr("x")? as f32,
                attr("y")? as f32,
                attr("width")? as f32,
                attr("height")? as f32,
            )
            .ok_or(BAD)?;
            if node.name == "ellipse" {
                PathBuilder::from_oval(bounds).ok_or(BAD)?
            } else {
                PathBuilder::from_rect(bounds)
            }
        }
        "line" | "polyline" | "polygon" => {
            let values = if node.name == "line" {
                vec![attr("x1")?, attr("y1")?, attr("x2")?, attr("y2")?]
            } else {
                get("points")
                    .ok_or(BAD)?
                    .split(|c: char| c == ',' || c.is_ascii_whitespace())
                    .filter(|s| !s.is_empty())
                    .take(8193)
                    .map(number)
                    .collect::<Result<Vec<_>>>()?
            };
            if !(4..=8192).contains(&values.len()) || !values.len().is_multiple_of(2) {
                return Err(BAD.into());
            }
            let mut b = PathBuilder::new();
            b.move_to(values[0] as f32, values[1] as f32);
            for v in values[2..].as_chunks::<2>().0 {
                b.line_to(v[0] as f32, v[1] as f32)
            }
            if node.name == "polygon" {
                b.close()
            }
            b.finish().ok_or(BAD)?
        }
        _ => return Err(BAD.into()),
    };
    if let Some(fill) = paint("fill", None)? {
        scene.mark(Some(path.clone()), fill, 0.)?;
    }
    if let Some(stroke) = paint("stroke", Some(BLACK))? {
        let width = number(get("stroke-width").unwrap_or("1"))?;
        if !(1..=128).contains(&width) {
            return Err(BAD.into());
        }
        scene.mark(Some(path), stroke, width as f32)?;
    }
    Ok(())
}

pub(super) fn draw(
    scene: &mut Scene,
    face: &Appearance,
    levels: &[String],
    component: &Component,
) -> Result<()> {
    scene.local = Transform::from_translate(-face.anchor.x as f32, -face.anchor.y as f32);
    for node in face.draw.children.iter().filter_map(|n| n.as_element()) {
        if !matches!(node.name.as_str(), "circ-port" | "circ-anchor") {
            shape(scene, node).map_err(|reason| format!("{}: {reason}", component.name))?;
        }
    }
    scene.local = Transform::identity();
    for (i, (_, p, _)) in face.pins.iter().enumerate() {
        scene.dot(p.x, p.y, 2.6, signal(levels, i)?)?;
    }
    if let Some(label) = component.attributes.get("label").filter(|s| !s.is_empty()) {
        scene.text(label, [0, -7], 12, BLACK, false, None)?;
    }
    Ok(())
}
