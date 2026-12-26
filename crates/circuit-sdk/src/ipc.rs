//! Local framing for single-use invitations and explicitly enabled SDK listeners.
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::io::{self, ErrorKind};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

pub async fn send<T: Serialize>(
    stream: &mut (impl AsyncWrite + Unpin),
    value: &T,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)?;
    let size = u32::try_from(bytes.len()).map_err(|_| ErrorKind::InvalidInput)?;
    stream.write_u32(size).await?;
    stream.write_all(&bytes).await?;
    stream.flush().await
}

pub async fn receive<T: DeserializeOwned>(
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
    format!("vibe-mcp-{}", hex::encode(&digest[..16]))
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
        pub fn bind_many(id: Uuid) -> io::Result<Self> {
            Self::bind(id)
        }
        pub async fn next(&mut self, _id: Uuid) -> io::Result<UnixStream> {
            self.0.accept().await.map(|p| p.0)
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
            Self::create(id, 1)
        }
        pub fn bind_many(id: Uuid) -> io::Result<Self> {
            Self::create(id, 64)
        }
        fn create(id: Uuid, capacity: usize) -> io::Result<Self> {
            ServerOptions::new()
                .first_pipe_instance(true)
                .reject_remote_clients(true)
                .max_instances(capacity)
                .create(address(id))
                .map(Self)
        }
        pub async fn next(&mut self, id: Uuid) -> io::Result<NamedPipeServer> {
            self.0.connect().await?;
            let next = ServerOptions::new()
                .reject_remote_clients(true)
                .max_instances(64)
                .create(address(id))?;
            Ok(std::mem::replace(&mut self.0, next))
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
pub use platform::{Client, Listener, connect};
