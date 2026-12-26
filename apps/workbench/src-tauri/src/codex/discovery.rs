//! Discover the local CLI without reading credentials or opening a conversation.
use super::{TIMEOUT, server::Client};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    env,
    path::{Path, PathBuf},
};
use tokio::time::timeout;

pub(super) const MISSING: &str = "未找到 Codex CLI。请安装后重试。";
pub(super) const UNAVAILABLE: &str = "暂时无法连接 Codex，请检查本机的 Codex CLI 后重试。";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Availability {
    Ready,
    Login,
    Missing,
    Unavailable,
}

fn status(reply: &Value) -> Availability {
    use Availability::*;
    match reply.get("authMethod") {
        Some(Value::String(method)) => match method.as_str() {
            "chatgpt" | "chatgptAuthTokens" | "apikey" | "bedrockApiKey" | "bedrockAccessKeys" => {
                Ready
            }
            _ => Unavailable,
        },
        Some(Value::Null) => match reply["requiresOpenaiAuth"].as_bool() {
            Some(true) => Login,
            Some(false) => Ready,
            None => Unavailable,
        },
        _ => Unavailable,
    }
}

impl Client {
    pub(super) async fn availability(&mut self) -> Availability {
        match self
            .request(
                "getAuthStatus",
                json!({"includeToken":false, "refreshToken":false}),
            )
            .await
        {
            Ok(reply) => status(&reply),
            Err(_) => Availability::Unavailable,
        }
    }

    // Only try another installation when the initial handshake fails.
    // Login status must never switch to a different installation or block
    // an explicit read of a local conversation.
    pub(super) async fn discover(programs: Vec<PathBuf>) -> Result<Self, Availability> {
        if programs.is_empty() {
            return Err(Availability::Missing);
        }
        let mut candidates = programs.into_iter();
        while let Some(program) = candidates.next() {
            // Leave time for another candidate if a broken launcher hangs.
            let budget = if candidates.len() == 0 {
                TIMEOUT
            } else {
                TIMEOUT / 3
            };
            if let Ok(Ok(client)) = timeout(budget, Self::open(&program)).await {
                return Ok(client);
            }
        }
        Err(Availability::Unavailable)
    }
}

// Desktop launchers may omit user paths or predate a new installation.
// Only check known program locations, never shell aliases or relative paths.
pub(super) fn programs() -> Vec<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = env::split_paths(&path).collect();
    dirs.extend(env::var_os("CODEX_INSTALL_DIR").map(PathBuf::from));
    #[cfg(unix)]
    if let Some(home) = env::home_dir() {
        dirs.push(home.join(".local/bin"));
        #[cfg(target_os = "macos")]
        dirs.push(home.join("Applications/Codex.app/Contents/Resources"));
    }
    #[cfg(target_os = "macos")]
    dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/Applications/Codex.app/Contents/Resources"),
    ]);
    #[cfg(target_os = "linux")]
    dirs.extend([
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/opt/codex-desktop/resources"),
    ]);
    #[cfg(windows)]
    {
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Programs/OpenAI/Codex/bin"));
        }
        if let Some(roaming) = env::var_os("APPDATA") {
            dirs.push(PathBuf::from(roaming).join("npm"));
        }
    }
    programs_in(dirs, env::current_dir().ok().as_deref())
}

fn programs_in(dirs: Vec<PathBuf>, cwd: Option<&Path>) -> Vec<PathBuf> {
    let mut programs = Vec::new();
    let mut seen = HashSet::new();
    let current = cwd.and_then(|p| p.canonicalize().ok());
    let mut include = |binary: PathBuf| {
        if !binary.is_file() {
            return;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if !binary
                .metadata()
                .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            {
                return;
            }
        }
        // Deduplicate aliases such as /bin and /usr/bin without changing argv[0].
        let target = binary.canonicalize().unwrap_or_else(|_| binary.clone());
        if target.parent() != current.as_deref() && seen.insert(target) {
            programs.push(binary);
        }
    };
    for dir in dirs
        .into_iter()
        .filter(|p| p.is_absolute() && Some(p.as_path()) != cwd)
    {
        include(dir.join(format!("codex{}", env::consts::EXE_SUFFIX)));
        #[cfg(windows)]
        {
            // npm can install just a .cmd shim on PATH. Use the native
            // binary directly to avoid cmd.exe and keep a real child handle.
            let (arch, target) = if cfg!(target_arch = "aarch64") {
                ("arm64", "aarch64-pc-windows-msvc")
            } else {
                ("x64", "x86_64-pc-windows-msvc")
            };
            let root = dir.join("node_modules/@openai");
            let cli = root.join("codex");
            let package = format!("codex-win32-{arch}");
            for base in [
                cli.join("node_modules/@openai").join(&package),
                root.join(&package),
                cli,
            ] {
                let vendor = base.join("vendor").join(target);
                include(vendor.join("bin/codex.exe"));
                include(vendor.join("codex/codex.exe"));
            }
        }
    }
    programs
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn only_explicit_login_requirements_offer_sign_in() {
        for mode in [
            "chatgpt",
            "chatgptAuthTokens",
            "apikey",
            "bedrockApiKey",
            "bedrockAccessKeys",
        ] {
            assert_eq!(status(&json!({"authMethod":mode})), Availability::Ready);
        }
        assert_eq!(
            status(&json!({"authMethod":null,"requiresOpenaiAuth":false})),
            Availability::Ready
        );
        assert_eq!(
            status(&json!({"authMethod":null,"requiresOpenaiAuth":true})),
            Availability::Login
        );
        for invalid in [
            json!({}),
            json!({"requiresOpenaiAuth":true}),
            json!({"authMethod":"unknown","requiresOpenaiAuth":false}),
            json!({"authMethod":null}),
        ] {
            assert_eq!(status(&invalid), Availability::Unavailable);
        }
        for (value, expected) in [
            (Availability::Ready, "ready"),
            (Availability::Login, "login"),
            (Availability::Missing, "missing"),
            (Availability::Unavailable, "unavailable"),
        ] {
            assert_eq!(serde_json::to_value(value).unwrap(), expected);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recheck_after_history_read_uses_new_login_and_creates_with_the_checked_cli() {
        use super::super::{ClientPool, writer};
        use std::os::unix::fs::{PermissionsExt, symlink};

        let root = env::temp_dir().join(format!("codex-check-{}", Uuid::new_v4()));
        let script = |dir: &str, body: &str| {
            let folder = root.join(dir);
            fs::create_dir_all(&folder).unwrap();
            let path = folder.join("codex");
            fs::write(&path, body).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            path
        };
        let ignored = script("cwd", "#!/bin/sh\nexit 1");
        let broken = script("broken", "#!/bin/sh\necho bad-frame");
        // This server snapshots its login on process startup, like a local
        // client that cannot see another process sign in until restarted.
        let cli = script(
            "cli",
            r#"#!/bin/sh
set -eu
[ "$*" = "app-server --listen stdio://" ]
required=true
if [ -f "$0.ready" ]; then required=false; fi
read -r request
echo '{"id":1,"result":{}}'
read -r initialized
read -r request
case "$request" in *'"getAuthStatus"'*) ;; *) exit 1 ;; esac
case "$request" in *'"includeToken":false'*) ;; *) exit 1 ;; esac
case "$request" in *'"refreshToken":false'*) ;; *) exit 1 ;; esac
echo '{"id":2,"result":{"authMethod":null,"requiresOpenaiAuth":'$required'}}'
read -r request
case "$request" in
  *'"thread/list"'*) echo '{"id":3,"result":{"data":[]}}' ;;
  *'"thread/start"'*)
    echo '{"id":3,"result":{"thread":{"id":"12345678-1234-1234-1234-123456789abc","cwd":"/"}}}'
    read -r request
    echo '{"id":4,"result":{}}' ;;
esac
"#,
        );
        symlink(root.join("cli"), root.join("alias")).unwrap();
        let paths = programs_in(
            vec![
                ".".into(),
                root.join("cwd"),
                root.join("broken"),
                root.join("cli"),
                root.join("alias"),
            ],
            ignored.parent(),
        );
        assert_eq!(paths, [broken.clone(), cli.clone()]);
        let pool = ClientPool::default();
        assert_eq!(pool.check(vec![]).await, Availability::Missing);
        assert_eq!(pool.check(vec![broken]).await, Availability::Unavailable);
        assert_eq!(pool.check(paths.clone()).await, Availability::Login);
        assert!(pool.0.lock().await.client.is_none());
        pool.with_client(async |client| client.threads("", None).await)
            .await
            .unwrap();
        fs::write(cli.with_extension("ready"), "").unwrap();
        assert_eq!(pool.check(paths).await, Availability::Ready);
        assert_eq!(pool.0.lock().await.program.as_ref(), Some(&cli));
        let (id, issue) = writer::create(&pool, Path::new("/"), "title", None)
            .await
            .unwrap();
        assert_eq!(id.to_string(), "12345678-1234-1234-1234-123456789abc");
        assert_eq!(issue, None);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn npm_native_package_layouts_are_accepted_without_executing_shims() {
        let root = env::temp_dir().join(format!("codex-check-{}", Uuid::new_v4()));
        let (arch, target) = if cfg!(target_arch = "aarch64") {
            ("arm64", "aarch64-pc-windows-msvc")
        } else {
            ("x64", "x86_64-pc-windows-msvc")
        };
        let vendor = root.join(format!(
            "node_modules/@openai/codex-win32-{arch}/vendor/{target}"
        ));
        for dir in ["bin", "codex"] {
            fs::create_dir_all(vendor.join(dir)).unwrap();
            fs::write(vendor.join(dir).join("codex.exe"), "").unwrap();
        }
        fs::write(root.join("codex.cmd"), "").unwrap();
        assert_eq!(
            programs_in(vec![root.clone()], None),
            [vendor.join("bin/codex.exe"), vendor.join("codex/codex.exe")]
        );
        fs::remove_dir_all(root).unwrap();
    }
}
