use std::{
    ffi::OsString,
    io::{self, Write},
    path::PathBuf,
};
use vibe_circuit_services::{
    Result, invalid,
    outline::{read, visible},
};

const HELP: &str = "\
vibelogisim  ·  数字电路工作台

  inspect  DESIGN.circ [--circuit NAME] [--json]   列出电路与声明的库，指定电路可看元件与坐标

以下命令使用本机 Python 3.10+ 和随附的开发库
  open     DESIGN.circ                 在桌面打开指定电路
  check    DESIGN.circ [CASES.json] [--json]  静态检查接线，给出用例时核对输入输出或时序
  diff     BEFORE.circ AFTER.circ [--json]   比较元件、驱动和走线
  run      SCRIPT.py [ARGS...]         运行自己的 Python 脚本
  components SRC --library CLASS -o JAR   离线编译自定义元件库，示例见 guide components
  live     list | inspect | render      查看和导出桌面正在编辑的电路
  connect  INVITATION [SCRIPT.py]      用窗口签发的一次性邀请连接未保存的电路
  guide                                查看本版的开发文档和可运行示例

用 vibelogisim 命令名 --help 查看用法。";

const INSPECT_HELP: &str = "\
vibelogisim inspect DESIGN.circ [--circuit NAME] [--json]
只读文件，不执行外部库。--circuit 展开指定电路的元件类型、坐标、标签和 ID。
";

fn command(args: impl Iterator<Item = OsString>, json: &mut bool) -> Result<String> {
    let args: Vec<_> = args.collect();
    // A bad flag before --json still needs a structured error. A filename
    // after the positional separator must never affect the output format.
    *json = args
        .iter()
        .take_while(|s| *s != "--")
        .any(|s| s == "--json");
    let mut args = args.into_iter();
    match args.next().as_deref().and_then(|s| s.to_str()) {
        None | Some("--help" | "-h") => return Ok(format!("{HELP}\n")),
        Some("inspect") => (),
        _ => return Err(invalid("请运行 vibelogisim --help 查看命令。")),
    }
    let (mut path, mut name) = (None, None);
    let mut positional = false;
    while let Some(arg) = args.next() {
        match arg.to_str().filter(|_| !positional) {
            Some("--") => positional = true,
            Some("--json") => (),
            Some("-h" | "--help") => return Ok(INSPECT_HELP.into()),
            Some(key) if key == "--circuit" || key.starts_with("--circuit=") => {
                if name.is_some() {
                    return Err(invalid("请只指定一张电路"));
                }
                let value = match key.strip_prefix("--circuit=") {
                    Some(s) => s.to_owned(),
                    None => args
                        .next()
                        .and_then(|s| s.into_string().ok())
                        .filter(|s| !s.starts_with('-'))
                        .ok_or_else(|| invalid("--circuit 需要电路名"))?,
                };
                if value.is_empty() {
                    return Err(invalid("--circuit 需要电路名"));
                }
                name = Some(value);
            }
            Some(s) if s.starts_with('-') => {
                return Err(invalid(format!("无法识别参数 {}", visible(s))));
            }
            _ if path.is_none() => path = Some(PathBuf::from(arg)),
            _ => return Err(invalid("一次只能读取一个文件")),
        }
    }
    let path = path.ok_or_else(|| invalid("请提供 DESIGN.circ"))?;
    let outline = read(&path, name.as_deref())?;
    if *json {
        let mut result = serde_json::to_value(&outline).map_err(|e| invalid(e.to_string()))?;
        result["ok"] = true.into();
        Ok(format!("{result}\n"))
    } else {
        Ok(outline.to_string())
    }
}

/// Print a read-only command result without starting any desktop runtime.
pub fn run_read_only(args: impl Iterator<Item = OsString>) -> i32 {
    let mut json = false;
    match command(args, &mut json) {
        Ok(output) => {
            if io::stdout().write_all(output.as_bytes()).is_ok() {
                0
            } else {
                1
            }
        }
        Err(e) => {
            if json {
                let _ = writeln!(
                    io::stdout(),
                    "{}",
                    serde_json::json!({"ok":false,"error":e})
                );
            } else {
                let _ = writeln!(io::stderr(), "{}  {}", e.code, visible(&e.message));
            }
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use vibe_circuit_services::outline::inspect;
    #[test]
    fn error_format_includes_late_flags_but_never_file_names() {
        let mut json = false;
        let run = |a: &[&str], json: &mut bool| command(a.iter().map(OsString::from), json);
        assert!(run(&["inspect", "--unknown", "--json"], &mut json).is_err());
        assert!(json);
        assert!(run(&["inspect", "--circuit", "--json"], &mut json).is_err());
        assert!(json);
        assert!(run(&["inspect", "--", "one", "--json"], &mut json).is_err());
        assert!(!json);
    }

    #[test]
    fn inspection_distinguishes_declarations_from_pins_and_preserves_direct_counts() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("双路 ' 1.circ");
        std::fs::write(
            &file,
            r##"<project source="2.15.0.2" version="1.0">
            <lib name="0" desc="#Wiring"/><lib name="3" desc="file#absent.circ"/>
            <main name="top"/>
            <circuit name="top">
              <comp name="U" loc="(20,30)"/><comp name="U" loc="(20,60)"/>
              <comp name="Pin" lib="3" loc="(0,0)"/>
              <comp name="Pin" lib="0" loc="(-10,0)"><a name="label" val="A"/></comp>
            </circuit><circuit name="U"/></project>"##,
        )
        .unwrap();
        let mut json = false;
        let args = vec![
            "inspect".into(),
            file.clone().into_os_string(),
            "--json".into(),
            "--circuit".into(),
            "top".into(),
        ];
        let cli: Value =
            serde_json::from_str(&command(args.into_iter(), &mut json).unwrap()).unwrap();
        let mut expected = inspect(&file, Some("top"), true).unwrap();
        expected["ok"] = true.into();
        assert_eq!(expected, cli);
        let sheet = &cli["circuits"][0];
        assert_eq!(sheet["subcircuits"]["U"], 2);
        assert_eq!(sheet["pins"].as_array().unwrap().len(), 1);
        assert_eq!(sheet["parts"][2]["origin"], "library");
        assert_eq!(sheet["parts"][3]["x"], -10);
        assert_eq!(read(&file, Some("absent")).err().unwrap().code, "NOT_FOUND");
        assert!(read(&file, None).unwrap().to_string().contains("未加载"));
        assert!(
            !visible("A\nB\u{1b}[31m\u{202e}")
                .chars()
                .any(char::is_control)
        );
    }
}
