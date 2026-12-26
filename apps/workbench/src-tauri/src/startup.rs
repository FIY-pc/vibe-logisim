//! Consume an explicit local open request once. The normal workspace
//! handles errors, unsaved documents, file identity and focus.
use std::{ffi::OsString, path::PathBuf, sync::Mutex};

pub struct Startup(Mutex<Option<PathBuf>>);

impl Startup {
    pub fn current() -> Self {
        Self::from_args(std::env::args_os().skip(1))
    }

    fn from_args(mut args: impl Iterator<Item = OsString>) -> Self {
        let request = (|| {
            if args.next()? != "--open-circuit" {
                return None;
            }
            let path = PathBuf::from(args.next()?);
            if args.next().is_some()
                || !path.is_absolute()
                || !path.extension()?.eq_ignore_ascii_case("circ")
            {
                return None;
            }
            Some(path)
        })();
        Self(Mutex::new(request))
    }

    fn take(&self) -> Option<PathBuf> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

#[tauri::command]
pub fn take_initial_circuit(
    window: tauri::Window,
    initial: tauri::State<'_, Startup>,
) -> Option<PathBuf> {
    (window.label() == "main").then(|| initial.take()).flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_circuit_is_consumed_once_and_never_guessed_from_other_arguments() {
        let path = std::env::temp_dir()
            .join("a b ' 示例.CIRC")
            .into_os_string();
        let parse = |args: Vec<OsString>| Startup::from_args(args.into_iter());
        let flag = OsString::from("--open-circuit");
        let granted = parse(vec![flag.clone(), path.clone()]);
        assert_eq!(granted.take(), Some(PathBuf::from(&path)));
        assert!(granted.take().is_none());
        for args in [
            vec![],
            vec![path.clone()],
            vec![flag.clone(), "a.circ".into()],
            vec![
                flag.clone(),
                std::env::temp_dir().join("a.py").into_os_string(),
            ],
            vec![flag, path, "--mcp".into()],
        ] {
            assert!(parse(args).take().is_none());
        }
    }
}
