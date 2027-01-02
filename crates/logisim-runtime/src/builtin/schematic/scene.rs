//! Build the geometry once. The two encoders see exactly the same paths,
//! including the glyphs. An SVG never fetches images, scripts or web fonts.
mod fonts;
use super::Result;
use fonts::Fonts;
use std::{collections::BTreeSet, fmt::Write};
use tiny_skia::{
    Color, FillRule, LineCap, LineJoin, Paint, Path, PathBuilder, PathSegment, Pixmap, Rect,
    Stroke, Transform,
};

pub(super) type Ink = u32; // RRGGBBAA, like the running canvas.
pub(super) const BLACK: Ink = 0x121820ff;
pub(super) const WHITE: Ink = 0xffffffff;
pub(super) const GRAY: Ink = 0x576473ff;
pub(super) const LIGHT: Ink = 0xf3f6faff;
const LIMIT: &str = "This drawing is too complex. Render a smaller subcircuit.";
const FULL: &str = "The image is too large. Lower the scale or render a smaller subcircuit.";
const MAX_BYTES: usize = 24 * 1024 * 1024;

pub struct Image {
    pub width: u32,
    pub height: u32,
    pub bytes: Vec<u8>,
    pub notes: Vec<String>,
}

#[derive(Clone, Copy)]
pub enum Format {
    Png,
    Svg,
}

struct Mark {
    path: Path,
    ink: Ink,
    width: f32, // zero denotes a fill
    label: Option<String>,
}

#[derive(Default)]
pub(super) struct Scene {
    marks: Vec<Mark>,
    bounds: Option<[f32; 4]>,
    pub origin: [i32; 2],
    pub local: Transform,
    pub notes: BTreeSet<String>,
    fonts: Fonts,
    points: usize,
}

impl Scene {
    pub fn mark(&mut self, path: Option<Path>, ink: Ink, width: f32) -> Result<()> {
        let Some(path) = path else { return Ok(()) };
        self.points += path.points().len();
        if self.points > 2_000_000 || self.marks.len() >= 180_000 {
            return Err(LIMIT.into());
        }
        let [x, y] = self.origin;
        let path = path
            .transform(self.local.post_translate(x as f32, y as f32))
            .ok_or(FULL)?;
        let b = path.bounds();
        let pad = width * 0.5;
        let next = [
            b.left() - pad,
            b.top() - pad,
            b.right() + pad,
            b.bottom() + pad,
        ];
        let [l, t, r, b] = self.bounds.get_or_insert(next);
        *l = l.min(next[0]);
        *t = t.min(next[1]);
        *r = r.max(next[2]);
        *b = b.max(next[3]);
        self.marks.push(Mark {
            path,
            ink,
            width,
            label: None,
        });
        Ok(())
    }

    pub fn line(&mut self, coords: &[i32], close: bool, ink: Ink, width: f32) -> Result<()> {
        let mut b = PathBuilder::new();
        for (i, p) in coords.as_chunks::<2>().0.iter().enumerate() {
            let (x, y) = (p[0] as f32, p[1] as f32);
            if i == 0 {
                b.move_to(x, y)
            } else {
                b.line_to(x, y)
            }
        }
        if close {
            b.close()
        }
        self.mark(b.finish(), ink, width)
    }

    pub fn rect(&mut self, [x, y, w, h]: [i32; 4], ink: Ink, width: f32) -> Result<()> {
        let path =
            Rect::from_xywh(x as f32, y as f32, w as f32, h as f32).map(PathBuilder::from_rect);
        self.mark(path, ink, width)
    }

    pub fn dot(&mut self, x: i32, y: i32, r: f32, ink: Ink) -> Result<()> {
        self.mark(PathBuilder::from_circle(x as f32, y as f32, r), ink, 0.)
    }

    /// A baseline anchor with optional centering and a hard advance budget.
    pub fn text(
        &mut self,
        s: &str,
        at: [i32; 2],
        size: i32,
        ink: Ink,
        center: bool,
        fit: Option<i32>,
    ) -> Result<()> {
        if s.is_empty() {
            return Ok(());
        }
        let (path, missing) = self.fonts.outline(s, at, size, center, fit)?;
        if missing {
            self.notes
                .insert("Missing glyphs are shown as Unicode values in brackets.".into());
        }
        if path.is_some() {
            self.mark(path, ink, 0.)?;
            self.marks.last_mut().unwrap().label = Some(s.to_owned());
        }
        Ok(())
    }

    pub fn encode(self, format: Format, scale: u32) -> Result<Image> {
        if !(1..=4).contains(&scale) {
            return Err("Scale must be an integer from 1 to 4.".into());
        }
        let [l, t, r, b] = self
            .bounds
            .ok_or("There are no drawable components or wires in this circuit.")?;
        let x = l.floor() as i32 - 18;
        let y = t.floor() as i32 - 18;
        let w = (r.ceil() as i32 - x + 18) as u32;
        let h = (b.ceil() as i32 - y + 18) as u32;
        let (width, height) = (
            w.checked_mul(scale).ok_or(FULL)?,
            h.checked_mul(scale).ok_or(FULL)?,
        );
        let bytes = match format {
            Format::Svg => {
                let mut svg = format!(
                    r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="{x} {y} {w} {h}" stroke-linecap="round" stroke-linejoin="round">"#
                );
                writeln!(
                    svg,
                    r#"<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="white"/>"#
                )
                .unwrap();
                for mark in self.marks {
                    mark.svg(&mut svg);
                    if svg.len() > MAX_BYTES {
                        return Err(LIMIT.into());
                    }
                }
                svg.push_str("</svg>\n");
                svg.into_bytes()
            }
            Format::Png => {
                if width > 16384
                    || height > 16384
                    || u64::from(width) * u64::from(height) > 24_000_000
                {
                    return Err(FULL.into());
                }
                let mut pixmap = Pixmap::new(width, height).ok_or(FULL)?;
                pixmap.fill(Color::WHITE);
                let ts = Transform::from_scale(scale as f32, scale as f32)
                    .pre_translate(-x as f32, -y as f32);
                for mark in self.marks {
                    mark.paint(&mut pixmap, ts)
                }
                let png = pixmap.encode_png().map_err(|e| e.to_string())?;
                if png.len() > MAX_BYTES {
                    return Err(FULL.into());
                }
                png
            }
        };
        Ok(Image {
            width,
            height,
            bytes,
            notes: self.notes.into_iter().collect(),
        })
    }
}

impl Mark {
    fn paint(&self, pixmap: &mut Pixmap, transform: Transform) {
        let mut paint = Paint::default();
        let [r, g, b, a] = self.ink.to_be_bytes();
        paint.set_color_rgba8(r, g, b, a);
        if self.width == 0. {
            pixmap.fill_path(&self.path, &paint, FillRule::Winding, transform, None);
        } else {
            let stroke = Stroke {
                width: self.width,
                line_cap: LineCap::Round,
                line_join: LineJoin::Round,
                ..Default::default()
            };
            pixmap.stroke_path(&self.path, &paint, &stroke, transform, None);
        }
    }

    fn svg(&self, out: &mut String) {
        let hex = self.ink >> 8;
        if self.width == 0. {
            write!(out, "<path fill=\"#{hex:06x}\"").unwrap();
        } else {
            write!(
                out,
                "<path fill=\"none\" stroke=\"#{hex:06x}\" stroke-width=\"{}\"",
                self.width
            )
            .unwrap();
        }
        if self.ink & 255 != 255 {
            write!(out, " opacity=\"{}\"", (self.ink & 255) as f32 / 255.).unwrap();
        }
        out.push_str(" d=\"");
        // The original drawing uses integral coordinates. Retain two extra
        // decimals for font outlines and curved strokes in the SVG.
        fn p(v: f32) -> f32 {
            (v * 100.).round() / 100.
        }
        for segment in self.path.segments() {
            match segment {
                PathSegment::MoveTo(a) => write!(out, "M{} {}", p(a.x), p(a.y)),
                PathSegment::LineTo(a) => write!(out, "L{} {}", p(a.x), p(a.y)),
                PathSegment::QuadTo(a, b) => {
                    write!(out, "Q{} {} {} {}", p(a.x), p(a.y), p(b.x), p(b.y))
                }
                PathSegment::CubicTo(a, b, c) => write!(
                    out,
                    "C{} {} {} {} {} {}",
                    p(a.x),
                    p(a.y),
                    p(b.x),
                    p(b.y),
                    p(c.x),
                    p(c.y)
                ),
                PathSegment::Close => out.write_char('Z'),
            }
            .unwrap();
        }
        if let Some(label) = &self.label {
            let safe = label
                .replace(
                    |c: char| {
                        (c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
                            || matches!(c, '\u{fffe}' | '\u{ffff}')
                    },
                    " ",
                )
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            writeln!(out, "\"><title>{safe}</title></path>").unwrap();
        } else {
            out.push_str("\"/>\n");
        }
    }
}
