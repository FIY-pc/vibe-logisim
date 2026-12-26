//! The native renderer paints on white. Color only the paper, leaving
//! electrical values, terminal dots, labels and wire colors intact.
use super::{Kind, Located, Viewport};
use image::{ImageEncoder, ImageFormat, codecs::png::PngEncoder};

pub(super) fn paint(png: &[u8], view: Viewport, items: &[Located]) -> Result<Vec<u8>, String> {
    let mut image = image::load_from_memory_with_format(png, ImageFormat::Png)
        .map_err(|_| "无法读取局部电路图。")?
        .into_rgb8();
    let pixels = |size: u32| (f64::from(size) * view.scale).ceil() as u32;
    if image.dimensions() != (pixels(view.width), pixels(view.height)) {
        return Err("图像大小与标注范围不符。".into());
    }

    // Take the strongest stroke per pixel. A bend shared by two segments
    // should not darken or look like an extra junction.
    let (w, h) = image.dimensions();
    let mut ink = vec![(0u8, false); (w * h) as usize];
    for item in items {
        let r = item.rect;
        let s = view.scale as f32;
        let left = (r.x - view.x) as f32 * s;
        let top = (r.y - view.y) as f32 * s;
        let right = left + r.width as f32 * s;
        let bottom = top + r.height as f32 * s;
        let marked = item.target.mark;
        let (radius, stroke, strength) = match item.target.kind {
            Kind::Wire => (0.0, (5.5 * s).max(3.), if marked { 0.78 } else { 0.48 }),
            Kind::Port => (
                (7.0 * s).max(5.),
                (1.3 * s).max(1.),
                if marked { 1. } else { 0.73 },
            ),
            Kind::Component => (
                (4.5 * s).max(3.),
                (1.0 * s).max(1.),
                if marked { 1. } else { 0.64 },
            ),
        };
        let pad = radius + stroke + 1.;
        let x0 = (left - pad) as u32;
        let x1 = w.min((right + pad).ceil() as u32);
        for y in (top - pad) as u32..h.min((bottom + pad).ceil() as u32) {
            let py = y as f32 + 0.5;
            let dy = (py - py.clamp(top, bottom)).abs();
            let mut color = |x: u32| {
                let px = x as f32 + 0.5;
                let dx = px - px.clamp(left, right);
                let distance = (dx * dx + dy * dy).sqrt();
                let amount = (stroke + 0.5 - (distance - radius).abs()).clamp(0., 1.);
                let slot = &mut ink[(y * w + x) as usize];
                let alpha = (amount * strength * 255.).round() as u8;
                *slot = (*slot).max((alpha, item.target.kind == Kind::Wire));
            };
            if dy == 0. && right > left && radius > 0. {
                // Skip the interior of large components.
                (x0..left.ceil() as u32).for_each(&mut color);
                (right as u32..x1).for_each(color);
            } else {
                (x0..x1).for_each(color);
            }
        }
    }
    for (pixel, (a, wire)) in image.pixels_mut().zip(ink) {
        if a > 0 && pixel.0 == [255; 3] {
            let orange = if wire {
                [236_u16, 113, 13]
            } else {
                [203, 75, 9]
            };
            for (channel, color) in pixel.0.iter_mut().zip(orange) {
                *channel = (255 - (255 - color) * u16::from(a) / 255) as u8;
            }
        }
    }
    let mut result = Vec::new();
    PngEncoder::new(&mut result)
        .write_image(&image, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|_| "无法写入局部电路图。")?;
    Ok(result)
}
