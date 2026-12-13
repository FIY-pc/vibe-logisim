//! Local file identity, shared by conditional saves and observers. A stamp
//! helps spot a replacement even when path, size and mtime are identical.
//! Content-sensitive operations still check the digest.
use crate::{Error, Result, digest};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
    time::SystemTime,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileStamp {
    length: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    key: (u64, u64, Option<SystemTime>),
    #[cfg(unix)]
    changed: (i64, i64),
    #[cfg(windows)]
    key: (u64, [u8; 16]),
    #[cfg(windows)]
    changed: i64,
}

#[derive(Debug)]
pub(crate) struct WriteReceipt {
    pub(crate) previous: Option<FileStamp>,
    pub(crate) written: FileStamp,
}

impl FileStamp {
    pub fn at(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        return Ok(Self::from_metadata(fs::metadata(path)?));
        #[cfg(windows)]
        Self::of(&File::open(path)?)
    }

    /// Inspect the directory entry itself when a library is a symlink.
    pub fn entry(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        return Ok(Self::from_metadata(fs::symlink_metadata(path)?));
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            };
            Self::of(
                &File::options()
                    .access_mode(FILE_READ_ATTRIBUTES)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
                    .open(path)?,
            )
        }
    }

    #[cfg(unix)]
    fn from_metadata(metadata: fs::Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self {
            length: metadata.len(),
            modified: metadata.modified().ok(),
            key: (metadata.dev(), metadata.ino(), metadata.created().ok()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }

    #[cfg(unix)]
    pub fn of(file: &File) -> io::Result<Self> {
        Ok(Self::from_metadata(file.metadata()?))
    }

    #[cfg(windows)]
    pub fn of(file: &File) -> io::Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_BASIC_INFO, FILE_ID_INFO, FileBasicInfo, FileIdInfo, GetFileInformationByHandleEx,
        };
        let info = file.metadata()?;
        let mut id = FILE_ID_INFO::default();
        let mut basic = FILE_BASIC_INFO::default();
        // The handle stays open. Each output buffer matches its information class.
        unsafe {
            if GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileIdInfo,
                (&raw mut id).cast(),
                size_of_val(&id) as u32,
            ) == 0
                || GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    (&raw mut basic).cast(),
                    size_of_val(&basic) as u32,
                ) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(Self {
            length: info.len(),
            modified: info.modified().ok(),
            key: (id.VolumeSerialNumber, id.FileId.Identifier),
            changed: basic.ChangeTime,
        })
    }

    /// The existing on-disk reference format. It stays stable across an
    /// in-place write, unlike the stamp used for change detection.
    pub fn identity_key(&self) -> String {
        #[cfg(unix)]
        return format!("{}:{}:{:?}", self.key.0, self.key.1, self.key.2);
        #[cfg(windows)]
        format!("{}:{:?}", self.key.0, self.key.1)
    }
}

fn source_error(error: io::Error) -> Error {
    if error.kind() == io::ErrorKind::NotFound {
        Error::ExternalChange
    } else {
        error.into()
    }
}

/// The complete new contents are already flushed. Serialize competing
/// windows on the old file itself without adding a lock file to the user's
/// project. Check the path *after* locking too: a waiting writer may have
/// opened the old inode just before another window replaced it.
pub(super) fn replace(
    temp: tempfile::NamedTempFile,
    target: &Path,
    expected: &str,
    in_place: bool,
    identity: Option<&FileStamp>,
) -> Result<(File, Option<FileStamp>)> {
    let mut original = File::open(target).map_err(source_error)?;
    match original.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => return Err(Error::ExternalChange),
        Err(fs::TryLockError::Error(e)) => return Err(e.into()),
    }
    let opened = FileStamp::of(&original)?;
    if identity.is_some_and(|required| required != &opened) {
        return Err(Error::ExternalChange);
    }
    let mut current = Vec::new();
    original.read_to_end(&mut current)?;
    if digest(&current) != expected {
        return Err(if in_place {
            Error::ExternalChange
        } else {
            Error::InvalidCommand("目标文件已存在或已经改变，请重新选择保存位置".into())
        });
    }
    temp.as_file()
        .set_permissions(original.metadata()?.permissions())?;
    if FileStamp::at(target).map_err(source_error)? != opened {
        return Err(Error::ExternalChange);
    }
    let written = temp.persist(target).map_err(|e| Error::Io(e.to_string()))?;
    drop(original);
    Ok((written, Some(opened)))
}
