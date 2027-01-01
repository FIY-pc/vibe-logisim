/// Encode words in Logisim's address/data format. Omitted trailing words are zero.
pub fn encode_rom(words: &[u32], address: u8, data: u8) -> String {
    use std::fmt::Write;
    let words = if words.is_empty() { &[0][..] } else { words };
    let count = words.iter().rposition(|&v| v != 0).map_or(1, |i| i + 1);
    let mut out = format!("addr/data: {} {}", address, data);
    // The reader wraps at eight encoded words, counting a repeated run
    // once only when it is long enough to use the count*value notation.
    let mut column = 0;
    for run in words[..count].chunk_by(|x, y| x == y) {
        let compressed = run.len() >= 4;
        for _ in 0..if compressed { 1 } else { run.len() } {
            out.push(if column == 0 { '\n' } else { ' ' });
            if compressed {
                write!(out, "{}*", run.len()).unwrap();
            }
            write!(out, "{:x}", run[0]).unwrap();
            column = (column + 1) % 8;
        }
    }
    out.push('\n');
    out
}

/// Decode the native ROM attribute. Missing trailing words read as zero.
/// Keep the same validation for the fast runner and program edits.
pub fn rom_words(text: &str, address: u8, data: u8) -> Result<Vec<u32>, String> {
    if !(2..=16).contains(&address) || !(1..=32).contains(&data) {
        return Err("ROM 需要 2 至 16 位地址和 1 至 32 位数据".into());
    }
    // ITA discards the rest of the first line after the geometry. Never
    // interpret extra header fields as data and simulate a different image.
    let mut lines = text.lines();
    let mut tokens = lines.next().unwrap_or_default().split_ascii_whitespace();
    if tokens.next() != Some("addr/data:")
        || tokens.next().and_then(|s| s.parse().ok()) != Some(address)
        || tokens.next().and_then(|s| s.parse().ok()) != Some(data)
    {
        return Err("ROM 内容与位宽不一致".into());
    }
    if tokens.next().is_some() {
        return Err("ROM 数据应从位宽声明的下一行开始".into());
    }
    let mut words = vec![];
    for token in lines.flat_map(str::split_ascii_whitespace) {
        let (count, value) = match token.split_once('*') {
            Some((n, v)) => (n.parse::<usize>().map_err(|_| "无效 ROM 重复次数")?, v),
            None => (1, token),
        };
        if count == 0 || count > (1usize << address) - words.len() {
            return Err("ROM 内容超出容量".into());
        }
        let value = u32::from_str_radix(value, 16).map_err(|_| "无效 ROM 字")?;
        if data < 32 && value >= 1 << data {
            return Err("ROM 内容超出数据位宽".into());
        }
        words.resize(words.len() + count, value);
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_header_and_native_line_breaks() {
        assert!(rom_words("addr/data: 2 4 1\n2 3", 2, 4).is_err());
        assert!(rom_words("addr/data: 2 4\n1\u{a0}2", 2, 4).is_err());
        let words = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 5, 15];
        let text = encode_rom(&words, 4, 4);
        assert_eq!(text, "addr/data: 4 4\n1 1 2 2 3 3 4 4\n4*5 f\n");
        assert_eq!(rom_words(&text, 4, 4).unwrap(), words);
        assert_eq!(encode_rom(&[], 8, 8), "addr/data: 8 8\n0\n");
    }

    #[test]
    fn exact_geometry_counts_and_widths() {
        assert_eq!(
            rom_words("addr/data: 2 8\n3*0 fF", 2, 8).unwrap(),
            [0, 0, 0, 255]
        );
        for raw in ["0*1", "100", "5*0", "4*0 1", "99999999999999999999999*1"] {
            assert!(rom_words(&format!("addr/data: 2 8\n{raw}"), 2, 8).is_err());
        }
        assert!(rom_words("addr/data: 3 8", 2, 8).is_err());
        assert!(rom_words("addr/data: 4 1", 4, 2).is_err());
    }
}
