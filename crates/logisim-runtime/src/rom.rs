/// Decode the native ROM attribute. Missing trailing words read as zero.
/// Keep the same validation for the fast runner and program edits.
pub fn rom_words(text: &str, address: u8, data: u8) -> Result<Vec<u32>, String> {
    if !(2..=16).contains(&address) || !(1..=32).contains(&data) {
        return Err("ROM 需要 2 至 16 位地址和 1 至 32 位数据".into());
    }
    let mut tokens = text.split_whitespace();
    if tokens.next() != Some("addr/data:")
        || tokens.next().and_then(|s| s.parse().ok()) != Some(address)
        || tokens.next().and_then(|s| s.parse().ok()) != Some(data)
    {
        return Err("ROM 内容与位宽不一致".into());
    }
    let mut words = vec![];
    for token in tokens {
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
