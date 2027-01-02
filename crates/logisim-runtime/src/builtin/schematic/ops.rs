//! Interpret only the vector commands emitted by the built-in editor and
//! the running canvas. No external SVG or Java drawing instructions enter here.
use super::{
    Result,
    scene::{BLACK, Ink, Scene},
};
use serde_json::Value;
use tiny_skia::{Path, PathBuilder, Rect};

const INVALID: &str = "Invalid vector command in the built-in symbol.";

pub(super) fn color(s: &str) -> Result<Ink> {
    let rgb = s.strip_prefix('#').ok_or(INVALID)?;
    let value = u32::from_str_radix(rgb, 16).map_err(|_| INVALID)?;
    match rgb.len() {
        6 => Ok(value << 8 | 255),
        8 => Ok(value),
        _ => Err(INVALID.into()),
    }
}

// The gate and chip builders emit absolute M/Q/Z paths only.
fn contour(s: &str) -> Result<Path> {
    let mut path = PathBuilder::new();
    let mut terms = s
        .strip_prefix('M')
        .ok_or(INVALID)?
        .trim_end_matches('Z')
        .split('Q');
    let nums = |chunk: &str| {
        chunk
            .split_ascii_whitespace()
            .map(|n| n.parse::<f32>().map_err(|_| INVALID))
            .collect::<std::result::Result<Vec<_>, _>>()
    };
    let [x, y] = nums(terms.next().ok_or(INVALID)?)?[..] else {
        return Err(INVALID.into());
    };
    path.move_to(x, y);
    for term in terms {
        let [x, y, u, v] = nums(term)?[..] else {
            return Err(INVALID.into());
        };
        path.quad_to(x, y, u, v);
    }
    if s.ends_with('Z') {
        path.close()
    }
    path.finish().ok_or_else(|| INVALID.into())
}

pub(super) fn rounded([x, y, w, h]: [i32; 4], aw: i32, ah: i32) -> Option<Path> {
    let (x, y, r, b) = (x as f32, y as f32, (x + w) as f32, (y + h) as f32);
    let (a, d) = (aw.min(w) as f32 / 2., ah.min(h) as f32 / 2.);
    let mut p = PathBuilder::new();
    p.move_to(x + a, y);
    p.line_to(r - a, y);
    p.quad_to(r, y, r, y + d);
    p.line_to(r, b - d);
    p.quad_to(r, b, r - a, b);
    p.line_to(x + a, b);
    p.quad_to(x, b, x, b - d);
    p.line_to(x, y + d);
    p.quad_to(x, y, x + a, y);
    p.close();
    p.finish()
}

fn arc([x, y, w, h]: [i32; 4], angle: i32, sweep: i32) -> Option<Path> {
    let (rx, ry) = (w as f32 / 2., h as f32 / 2.);
    let (cx, cy) = (x as f32 + rx, y as f32 + ry);
    let mut path = PathBuilder::new();
    let mut theta = -(angle as f32).to_radians();
    let segments = sweep.unsigned_abs().div_ceil(90);
    let step = -(sweep as f32).to_radians() / segments as f32;
    let k = 4. / 3. * (step / 4.).tan();
    path.move_to(cx + rx * theta.cos(), cy + ry * theta.sin());
    for _ in 0..segments {
        let (s, c) = theta.sin_cos();
        theta += step;
        let (u, v) = theta.sin_cos();
        path.cubic_to(
            cx + rx * (c - k * s),
            cy + ry * (s + k * c),
            cx + rx * (v + k * u),
            cy + ry * (u - k * v),
            cx + rx * v,
            cy + ry * u,
        );
    }
    path.finish()
}

impl Scene {
    pub(super) fn draw_ops(&mut self, ops: &[Value]) -> Result<()> {
        let (mut ink, mut pen, mut font) = (BLACK, 1., 12);
        for op in ops {
            let n = |i: usize| {
                op[i]
                    .as_i64()
                    .and_then(|n| i32::try_from(n).ok())
                    .ok_or(INVALID)
            };
            let s = |i: usize| op[i].as_str().ok_or(INVALID);
            let cmd = s(0)?;
            let width = if cmd.as_bytes().first().is_some_and(u8::is_ascii_lowercase) {
                0.
            } else {
                pen
            };
            let bounds = || Ok::<_, &str>([n(1)?, n(2)?, n(3)?, n(4)?]);
            match cmd {
                "C" => ink = color(s(1)?)?,
                "W" => pen = op[1].as_f64().ok_or(INVALID)? as f32,
                "F" => font = n(3)?,
                "T" => self.text(s(1)?, [n(2)?, n(3)?], font, ink, false, None)?,
                "L" => self.line(&bounds()?, false, ink, width)?,
                "R" | "r" => self.rect(bounds()?, ink, width)?,
                "Q" | "q" => self.mark(rounded(bounds()?, n(5)?, n(6)?), ink, width)?,
                "O" | "o" => {
                    let [x, y, w, h] = bounds()?;
                    let mut path = PathBuilder::new();
                    if let Some(rect) = Rect::from_xywh(x as f32, y as f32, w as f32, h as f32) {
                        path.push_oval(rect);
                    }
                    self.mark(path.finish(), ink, width)?;
                }
                "A" => self.mark(arc(bounds()?, n(5)?, n(6)?), ink, width)?,
                "G" | "g" | "Y" => {
                    let points = op[1]
                        .as_array()
                        .ok_or(INVALID)?
                        .iter()
                        .map(|v| v.as_i64().and_then(|n| n.try_into().ok()).ok_or(INVALID))
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    self.line(&points, cmd != "Y", ink, width)?;
                }
                "P" => self.mark(Some(contour(s(1)?)?), ink, width)?,
                // The schematic shows every short gate input lead, wired or not.
                "U" => {}
                _ => return Err(format!("Unsupported built-in drawing operation: {cmd}")),
            }
        }
        Ok(())
    }
}
