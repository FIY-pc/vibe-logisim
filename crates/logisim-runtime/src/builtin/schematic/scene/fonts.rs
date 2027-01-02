//! Use bundled Latin glyphs even on hosts with no fonts. Extra glyphs can
//! come from a system face, never from a path provided by a circuit.
use super::{LIMIT, Path, PathBuilder, Result};
use std::cell::OnceCell;
use ttf_parser::{Face, GlyphId, OutlineBuilder};

const SYSTEM: &[(&str, u32)] = &[
    #[cfg(target_os = "windows")]
    ("C:\\Windows\\Fonts\\msyh.ttc", 0),
    #[cfg(target_os = "windows")]
    ("C:\\Windows\\Fonts\\simsun.ttc", 0),
    #[cfg(target_os = "macos")]
    ("/System/Library/Fonts/PingFang.ttc", 0),
    #[cfg(target_os = "macos")]
    ("/System/Library/Fonts/STHeiti Light.ttc", 0),
    #[cfg(target_os = "linux")]
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2),
    #[cfg(target_os = "linux")]
    ("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", 2),
    #[cfg(target_os = "linux")]
    (
        "/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJK-Regular.ttc",
        2,
    ),
    #[cfg(target_os = "linux")]
    ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0),
    #[cfg(target_os = "linux")]
    ("/usr/share/fonts/wenquanyi/wqy-zenhei.ttc", 0),
];

struct Pen {
    path: PathBuilder,
    x: f32,
    y: f32,
    scale: f32,
    points: usize,
}
impl OutlineBuilder for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.points += 1;
        self.path
            .move_to(self.x + self.scale * x, self.y - self.scale * y)
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.points += 1;
        self.path
            .line_to(self.x + self.scale * x, self.y - self.scale * y)
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.points += 2;
        self.path.quad_to(
            self.x + self.scale * x1,
            self.y - self.scale * y1,
            self.x + self.scale * x,
            self.y - self.scale * y,
        )
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.points += 3;
        self.path.cubic_to(
            self.x + self.scale * x1,
            self.y - self.scale * y1,
            self.x + self.scale * x2,
            self.y - self.scale * y2,
            self.x + self.scale * x,
            self.y - self.scale * y,
        )
    }
    fn close(&mut self) {
        self.path.close()
    }
}

pub(super) struct Fonts {
    latin: Face<'static>,
    system: OnceCell<Option<(Vec<u8>, u32)>>,
}

impl Default for Fonts {
    fn default() -> Self {
        Self {
            latin: Face::parse(ttf_noto_sans::REGULAR, 0).expect("embedded Noto Sans"),
            system: OnceCell::new(),
        }
    }
}

impl Fonts {
    fn system(&self) -> Option<Face<'_>> {
        let (bytes, index) = self
            .system
            .get_or_init(|| {
                SYSTEM.iter().find_map(|&(file, index)| {
                    let bytes = std::fs::read(file).ok()?;
                    Face::parse(&bytes, index).ok()?;
                    Some((bytes, index))
                })
            })
            .as_ref()?;
        Face::parse(bytes, *index).ok()
    }

    pub(super) fn outline(
        &self,
        s: &str,
        [x, y]: [i32; 2],
        size: i32,
        center: bool,
        fit: Option<i32>,
    ) -> Result<(Option<Path>, bool)> {
        if s.len() > 16384 {
            return Err(LIMIT.into());
        }
        let extra = if s.is_ascii() { None } else { self.system() };
        let mut missing = false;
        let mut glyphs = Vec::new();
        let mut width = 0.;
        let mut add = |face: &Face, id: GlyphId, system: bool| {
            let scale = size as f32 / f32::from(face.units_per_em());
            glyphs.push((system, id, width, scale));
            width += f32::from(face.glyph_hor_advance(id).unwrap_or_default()) * scale;
        };
        for c in s.chars() {
            let c = if c.is_control() { ' ' } else { c };
            if let Some(id) = self.latin.glyph_index(c) {
                add(&self.latin, id, false);
            } else if let Some((face, id)) =
                extra.as_ref().and_then(|f| Some((f, f.glyph_index(c)?)))
            {
                add(face, id, true);
            } else {
                missing = true;
                for symbol in format!("[{:04X}]", c as u32).chars() {
                    add(
                        &self.latin,
                        self.latin.glyph_index(symbol).unwrap_or(GlyphId(0)),
                        false,
                    );
                }
            }
        }
        let ratio = fit.map_or(1., |budget| (budget.max(1) as f32 / width.max(1.)).min(1.));
        let left = if center {
            x as f32 - width * ratio * 0.5
        } else {
            x as f32
        };
        let mut pen = Pen {
            path: PathBuilder::new(),
            x: 0.,
            y: y as f32,
            scale: 1.,
            points: 0,
        };
        for (system, id, offset, scale) in glyphs {
            let face = if system {
                extra.as_ref().unwrap()
            } else {
                &self.latin
            };
            pen.x = left + ratio * offset;
            pen.scale = scale * ratio;
            face.outline_glyph(id, &mut pen);
            if pen.points > 120_000 {
                return Err(LIMIT.into());
            }
        }
        Ok((pen.path.finish(), missing))
    }
}
