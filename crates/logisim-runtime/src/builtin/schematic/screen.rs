//! Placement is relative to the first pin, as in screenLayout.ts and
//! Panel.java. Memory always comes from the selected occurrence.
use super::{
    Result,
    scene::{BLACK, GRAY, Ink, LIGHT, Scene, WHITE},
};
use serde::Deserialize;
use tiny_skia::Transform;
use vibe_circuit_document::display::{Display, Vram, VramKind};

#[derive(Deserialize)]
struct Placement {
    x: f32,
    y: f32,
    extent: f32,
}
#[derive(Deserialize)]
struct Input {
    name: String,
}
#[derive(Deserialize)]
struct Panel {
    size: [u16; 2],
    inputs: Vec<Input>,
    screen: Option<Placement>,
}

fn short(name: &str) -> (String, i32) {
    let width = |c: char| if c.is_ascii() { 6 } else { 10 };
    let mut n: i32 = name.chars().map(width).sum();
    if n <= 60 {
        return (name.to_owned(), n);
    }
    let mut letters = name.chars().collect::<Vec<_>>();
    let suffix = letters.split_off(letters.len() - 2);
    n += 10;
    while n > 60 {
        n -= width(letters.pop().expect("long label"))
    }
    letters.push('…');
    letters.extend(suffix);
    (letters.into_iter().collect(), n)
}

impl Panel {
    fn layout(&self, dock: i32) -> Result<Transform> {
        let [width, height] = self.size.map(f32::from);
        let count = self.inputs.len() as i32;
        let top = (count * 20).clamp(120, 180) as f32;
        let (mut x, mut y, scale) = if let Some(p) = &self.screen {
            if p.x.abs() > 131070. || p.y.abs() > 131070. || !(40.0..=65535.).contains(&p.extent) {
                return Err("Invalid screen position or size.".into());
            }
            (p.x, p.y, p.extent / width.max(height))
        } else {
            let x = if dock == 0 {
                0.
            } else {
                ((dock + 19) / 10 * 10) as f32
            };
            let scale = ((220. - x) / width).min(top / height);
            (
                x,
                (((count - 1).max(0) as f32 * 20. - height * scale) / 2. + 0.5).floor(),
                scale,
            )
        };
        if dock > 0 {
            let right = dock as f32 + 10. - x;
            let left = x + width * scale + 10.;
            let up = y + height * scale + 20.;
            let down = count as f32 * 20. - y;
            let delta = right.min(left).min(up).min(down);
            if delta > 0. {
                if delta == right {
                    x += delta
                } else if delta == left {
                    x -= delta
                } else if delta == up {
                    y -= delta
                } else {
                    y += delta
                }
            }
        }
        Ok(Transform::from_scale(scale, scale).post_translate(x, y))
    }
}

pub(super) fn draw(
    scene: &mut Scene,
    raw: &str,
    frame: Option<&str>,
    levels: &[String],
) -> Result<()> {
    let panel: Panel = serde_json::from_str(raw).map_err(|_| "Invalid display layout.")?;
    let display = Display::parse(raw).map_err(|_| "Invalid display definition.")?;
    let labels = panel
        .inputs
        .iter()
        .map(|i| short(&i.name))
        .collect::<Vec<_>>();
    let dock = labels
        .iter()
        .map(|(_, w)| (w + 15).max(26))
        .max()
        .unwrap_or(0);
    if dock > 0 {
        let rect = [0, -10, dock, labels.len() as i32 * 20];
        scene.rect(rect, LIGHT, 0.)?;
        scene.rect(rect, GRAY, 1.)?;
        for (index, (label, _)) in labels.iter().enumerate() {
            let y = index as i32 * 20;
            scene.dot(0, y, 2.6, super::signal(levels, index)?)?;
            scene.text(label, [7, y + 3], 10, BLACK, false, Some(dock - 11))?;
        }
    }
    scene.local = panel.layout(dock)?;
    let [w, h] = panel.size.map(i32::from);
    let area = [0, 0, w, h];
    if let Some(vram) = display.vram {
        if let Some(image) = frame {
            scene.rect(area, 0xff, 0.)?;
            cells(scene, vram, image, w, h)?;
        } else {
            scene.rect(area, 0x172033ff, 0.)?;
            let caption = match vram.kind {
                VramKind::Pixel => "Pixel VRAM",
                VramKind::Text => "Text VRAM",
            };
            scene.text(
                caption,
                [w / 2, h / 2 - 3],
                w / 10,
                WHITE,
                true,
                Some(w - 10),
            )?;
            let dimensions = format!("{} × {}    {} bit", vram.width, vram.height, vram.bits);
            scene.text(
                &dimensions,
                [w / 2, h / 2 + w / 10],
                w / 15,
                0xaac1ddff,
                true,
                Some(w - 10),
            )?;
        }
    } else {
        // A layer expression is not a hardware framebuffer. Never evaluate
        // user scripts or fetch images just to draw a schematic.
        scene
            .notes
            .insert("Custom panels show their connectors and bounds only.".into());
        scene.rect(area, LIGHT, 0.)?;
        scene.text(
            "Custom Panel",
            [w / 2, h / 2],
            (w / 10).max(1),
            GRAY,
            true,
            Some(w - 4),
        )?;
    }
    scene.rect(area, GRAY, (w.max(h) as f32 / 400.).clamp(0.5, 8.))?;
    scene.local = Transform::identity();
    Ok(())
}

const VGA: [Ink; 16] = [
    0x000000ff, 0x0000aaff, 0x00aa00ff, 0x00aaaaff, 0xaa0000ff, 0xaa00aaff, 0xaa5500ff, 0xaaaaaaff,
    0x555555ff, 0x5555ffff, 0x55ff55ff, 0x55ffffff, 0xff5555ff, 0xff55ffff, 0xffff55ff, 0xffffffff,
];
fn pixel(value: u32, bits: u8) -> Ink {
    if bits == 1 {
        return if value == 0 { 0xff } else { WHITE };
    }
    if bits == 4 {
        return VGA[value as usize];
    }
    let channel = |v: u32, max: u32| ((v & max) * 255 + max / 2) / max;
    let (r, g, b) = if bits == 8 {
        (
            channel(value >> 5, 7),
            channel(value >> 2, 7),
            channel(value, 3),
        )
    } else {
        (
            channel(value >> 11, 31),
            channel(value >> 5, 63),
            channel(value, 31),
        )
    };
    (r << 24) | (g << 16) | (b << 8) | 255
}

fn cells(scene: &mut Scene, v: Vram, frame: &str, w: i32, h: i32) -> Result<()> {
    let digits = usize::from(v.bits.div_ceil(4));
    if frame.len() != v.cells() * digits || !frame.is_ascii() {
        return Err("Incomplete VRAM frame.".into());
    }
    let cw = w / i32::from(v.width);
    let ch = h / i32::from(v.height);
    for y in 0..usize::from(v.height) {
        // Merge adjacent equal background cells to keep vector output small.
        let mut previous = 0xff;
        let mut start = 0;
        let mut text = vec![];
        let row = y * usize::from(v.width);
        for x in 0..=usize::from(v.width) {
            let ink = if x == usize::from(v.width) {
                0xff
            } else {
                let i = (row + x) * digits;
                let value = u32::from_str_radix(&frame[i..i + digits], 16)
                    .map_err(|_| "Invalid VRAM word.")?;
                if v.kind == VramKind::Pixel {
                    pixel(value, v.bits)
                } else {
                    let c = value as u8;
                    if (32..=126).contains(&c) && c != 32 {
                        let fg = if v.bits == 8 { 7 } else { (value >> 8) & 15 };
                        text.push((x, c, VGA[fg as usize]));
                    }
                    VGA[(value >> 12) as usize]
                }
            };
            if ink != previous {
                if previous != 0xff {
                    scene.rect(
                        [start * cw, y as i32 * ch, (x as i32 - start) * cw, ch],
                        previous,
                        0.,
                    )?;
                }
                previous = ink;
                start = x as i32;
            }
        }
        for (x, c, ink) in text {
            scene.text(
                &char::from(c).to_string(),
                [x as i32 * cw + cw / 2, y as i32 * ch + 12],
                13,
                ink,
                true,
                Some(cw),
            )?;
        }
    }
    Ok(())
}

#[test]
fn color_words_use_the_same_bit_order_as_the_display_buses() {
    assert_eq!(pixel(0, 1), 0x000000ff);
    assert_eq!(pixel(1, 1), WHITE);
    assert_eq!(pixel(6, 4), 0xaa5500ff);
    assert_eq!(pixel(14, 4), 0xffff55ff);
    for (bits, red, green, blue) in [(8, 0xe0, 0x1c, 3), (16, 0xf800, 0x7e0, 0x1f)] {
        assert_eq!(pixel(red, bits), 0xff0000ff);
        assert_eq!(pixel(green, bits), 0x00ff00ff);
        assert_eq!(pixel(blue, bits), 0x0000ffff);
        assert_eq!(pixel(red | green | blue, bits), WHITE);
    }
}
