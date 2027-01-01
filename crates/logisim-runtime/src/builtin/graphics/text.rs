//! Text is an annotation with no terminals. Measure an approximate box
//! without depending on installed fonts. The two ASCII profiles cover
//! U+0020 through U+007E, measured with Java Dialog plain 12 and bold 14
//! FontMetrics on a BufferedImage. The drawing retains its original font.
use super::Part;
const PLAIN: [u8; 95] = [
    3, 3, 5, 8, 7, 10, 9, 3, 4, 4, 7, 7, 3, 4, 3, 4, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 3, 3, 7, 7, 7,
    5, 11, 8, 8, 8, 9, 7, 6, 9, 9, 4, 3, 7, 6, 11, 9, 9, 7, 9, 7, 7, 7, 9, 7, 11, 7, 7, 7, 4, 4, 4,
    7, 5, 3, 7, 7, 6, 7, 7, 4, 7, 7, 3, 3, 6, 3, 11, 7, 7, 7, 7, 5, 6, 4, 7, 6, 9, 6, 6, 6, 5, 7,
    5, 7,
];
const BOLD: [u8; 95] = [
    4, 4, 7, 9, 8, 13, 11, 4, 5, 5, 8, 8, 4, 4, 4, 6, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 4, 4, 8, 8, 8,
    7, 13, 10, 9, 9, 10, 8, 8, 10, 11, 5, 5, 9, 8, 13, 11, 11, 9, 11, 9, 8, 8, 11, 9, 14, 9, 9, 8,
    5, 6, 5, 8, 6, 5, 8, 9, 7, 9, 8, 5, 9, 9, 4, 4, 9, 4, 14, 9, 9, 9, 9, 6, 7, 6, 9, 8, 12, 8, 8,
    7, 6, 8, 6, 8,
];

impl Part {
    // ITA treats '$' as a line separator except in its older 2.15 reader.
    pub(super) fn text_bounds(&self) -> [i32; 4] {
        let text = &self.attrs["text"];
        let text = text.strip_suffix(' ').unwrap_or(text);
        if text.is_empty() {
            return [0; 4];
        }
        let mut font = self.attrs["font"].split_whitespace();
        let fixed = matches!(font.next(), Some("Monospaced" | "DialogInput"));
        let bold = matches!(font.next(), Some("bold" | "bolditalic"));
        let size = font
            .next()
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(12);
        let (widths, em, asc, height) = if bold {
            (&BOLD, 14, 15, 20)
        } else {
            (&PLAIN, 12, 13, 17)
        };
        let scaled = |n: i32| (n * size + em / 2) / em;
        let ascent = scaled(asc);
        let mut h = scaled(height) - ascent;
        let mut w = 0;
        for line in text.split(|c| !self.legacy && c == '$') {
            let units = line
                .chars()
                .map(|c| match c {
                    ' '..='~' if fixed => (em * 3 + 2) / 5,
                    ' '..='~' => i32::from(widths[c as usize - 32]),
                    '\r' | '\n' | '\t' | '\u{200b}' => 0,
                    '\u{a0}' => 3,
                    _ => em,
                })
                .sum::<i32>();
            w = w.max(scaled(units));
            h += ascent;
        }
        let x = match self.attrs["halign"].as_str() {
            "left" => 0,
            "right" => w,
            _ => w / 2,
        };
        let y = match self.attrs["valign"].as_str() {
            "top" => 0,
            "bottom" => h,
            "center" => ascent / 2,
            _ => ascent,
        };
        [-4 - x, -4 - y, w + 8, h + 8]
    }
}
