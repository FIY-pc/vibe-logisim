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
Usage: vibelogisim COMMAND [OPTIONS]

Read a circuit file without Python
  inspect     List circuits, pins and libraries without loading external code

With Python 3.10 or later
  check       Check wiring or run test cases
  diff        Compare components, wires and signal drivers
  render      Draw a PNG or SVG without Java or a desktop
  run         Run a Python script or a bundled example
  components  Build a Logisim-ITA library from Java sources
  open        Open a circuit in the desktop app
  live        Work with a circuit open in the desktop app
  connect     Accept a one-time invitation from the desktop app
  guide       Browse offline guides, API entries and examples

Try it
  vibelogisim inspect DESIGN.circ
  vibelogisim run --example inverter
  vibelogisim guide --lang zh
  vibelogisim COMMAND --help

For an AI agent quick reference, run vibelogisim guide agent.";

const INSPECT_HELP: &str = "\
Usage: vibelogisim inspect DESIGN.circ [--circuit NAME] [--json]

Read a file without loading external libraries.

  --circuit NAME  Show component IDs, types, positions and labels in one circuit
  --json          Print the result as JSON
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
        _ => {
            return Err(invalid(
                "Run vibelogisim --help to see the available commands.",
            ));
        }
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
                    return Err(invalid("Specify --circuit only once."));
                }
                let value = match key.strip_prefix("--circuit=") {
                    Some(s) => s.to_owned(),
                    None => args
                        .next()
                        .and_then(|s| s.into_string().ok())
                        .filter(|s| !s.starts_with('-'))
                        .ok_or_else(|| invalid("--circuit needs a circuit name."))?,
                };
                if value.is_empty() {
                    return Err(invalid("--circuit needs a circuit name."));
                }
                name = Some(value);
            }
            Some(s) if s.starts_with('-') => {
                return Err(invalid(format!("Unknown option {}", visible(s))));
            }
            _ if path.is_none() => path = Some(PathBuf::from(arg)),
            _ => return Err(invalid("Specify one circuit file at a time.")),
        }
    }
    let path = path.ok_or_else(|| invalid("Specify a .circ file to inspect."))?;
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
    fn portable_help_covers_the_host_and_python_commands() {
        let help = command(["--help".into()].into_iter(), &mut false).unwrap();
        for command in [
            "inspect",
            "check",
            "diff",
            "run",
            "components",
            "open",
            "live",
            "connect",
            "guide",
        ] {
            assert!(help.contains(&format!("  {command} ")));
        }
        assert!(help.contains("without Python"));
        assert!(help.contains("guide --lang zh"));
        assert!(help.contains("vibelogisim guide agent"));
        let usage = command(["inspect".into(), "-h".into()].into_iter(), &mut false).unwrap();
        assert!(usage.contains("without loading external libraries"));
        assert!(help.is_ascii() && usage.is_ascii());
    }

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
        assert!(
            read(&file, None)
                .unwrap()
                .to_string()
                .contains("not loaded")
        );
        assert!(
            !visible("A\nB\u{1b}[31m\u{202e}")
                .chars()
                .any(char::is_control)
        );
    }
}
