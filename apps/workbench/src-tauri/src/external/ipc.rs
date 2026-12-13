//! Single-use local rendezvous. No TCP listener, user-supplied path, port,
//! discovery registry or reusable credentials. The invitation locates one
//! listener. Only the window can authorize the connected stream.
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::io::{self, ErrorKind};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Hello {
    pub invitation: Uuid,
    pub client: String,
}

pub(super) type Reply = Result<serde_json::Value, String>;

pub(super) async fn send<T: Serialize>(
    stream: &mut (impl AsyncWrite + Unpin),
    value: &T,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)?;
    let size = u32::try_from(bytes.len()).map_err(|_| ErrorKind::InvalidInput)?;
    stream.write_u32(size).await?;
    stream.write_all(&bytes).await?;
    stream.flush().await
}

pub(super) async fn receive<T: DeserializeOwned>(
    stream: &mut (impl AsyncRead + Unpin),
    limit: usize,
) -> io::Result<T> {
    let size = stream.read_u32().await? as usize;
    if size > limit {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut buf = vec![0; size];
    stream.read_exact(&mut buf).await?;
    Ok(serde_json::from_slice(&buf)?)
}

fn name(id: Uuid) -> String {
    let digest = Sha256::digest(id.as_bytes());
    format!("vibe-mcp-{:.32}", format!("{digest:x}"))
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{fs, os::unix::fs::DirBuilderExt, path::PathBuf};
    use tokio::net::{UnixListener, UnixStream};
    pub type Client = UnixStream;

    // Clients can have a different TMPDIR. Keep this short enough for
    // sockaddr_un on macOS too. Never open or remove a pre-existing entry.
    fn directory(id: Uuid) -> PathBuf {
        PathBuf::from("/tmp").join(name(id))
    }

    struct Directory(PathBuf);
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.0.join("pipe"));
            let _ = fs::remove_dir(&self.0);
        }
    }
    pub struct Listener(UnixListener, Directory);
    impl Listener {
        pub fn bind(id: Uuid) -> io::Result<Self> {
            let dir = directory(id);
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
            let guard = Directory(dir);
            Ok(Self(UnixListener::bind(guard.0.join("pipe"))?, guard))
        }
        pub async fn accept(self) -> io::Result<UnixStream> {
            let (stream, _) = self.0.accept().await?;
            drop(self.1);
            Ok(stream)
        }
    }
    pub async fn connect(id: Uuid) -> io::Result<Client> {
        UnixStream::connect(directory(id).join("pipe")).await
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };
    pub type Client = NamedPipeClient;
    fn address(id: Uuid) -> String {
        format!(r"\\.\pipe\{}", name(id))
    }
    pub struct Listener(NamedPipeServer);
    impl Listener {
        pub fn bind(id: Uuid) -> io::Result<Self> {
            ServerOptions::new()
                .first_pipe_instance(true)
                .reject_remote_clients(true)
                .max_instances(1)
                .create(address(id))
                .map(Self)
        }
        pub async fn accept(self) -> io::Result<NamedPipeServer> {
            self.0.connect().await?;
            Ok(self.0)
        }
    }
    pub async fn connect(id: Uuid) -> io::Result<Client> {
        ClientOptions::new().open(address(id))
    }
}
pub(super) use platform::{Client, Listener, connect};
