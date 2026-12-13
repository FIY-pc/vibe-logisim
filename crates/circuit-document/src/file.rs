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
        Self::of(&Self::entry_handle(path)?)
    }

    #[cfg(windows)]
    fn entry_handle(path: &Path) -> io::Result<File> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        };
        File::options()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
    }

    /// Capture the file ID before renaming. A handle opened on the
    /// temporary path can lose its volume number after a move. Pin the
    /// new entry while the writer still holds the old ID, then get the
    /// final timestamps after the writing handle has closed.
    #[cfg(windows)]
    pub(super) fn published(self, written: File, target: &Path) -> Option<Self> {
        let entry = Self::entry_handle(target).ok()?;
        drop(written);
        let published = Self::of(&entry).ok()?;
        (self.key == published.key).then_some(published)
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

/// Serialize replacements of an existing file by cooperating windows.
/// Keep the guard until the target has moved. Third-party editors can
/// ignore the lock, so also check the expected contents and the path.
pub struct FileReplacement {
    #[cfg(unix)]
    _original: File,
    #[cfg(windows)]
    _lease: std::os::windows::io::OwnedHandle,
    stamp: FileStamp,
    permissions: fs::Permissions,
}

impl FileReplacement {
    pub fn lock(target: &Path) -> Result<Self> {
        Self::acquire(target, None)
    }

    fn acquire(target: &Path, contents: Option<&mut Vec<u8>>) -> Result<Self> {
        // Windows can deny replacement while the old file is open. Take
        // a session-local name *before* opening it and close the old
        // handle before publishing, keeping the name until we are done.
        #[cfg(windows)]
        let lease = windows_lease(target)?;
        let mut original = File::open(target).map_err(source_error)?;
        #[cfg(unix)]
        match original.try_lock() {
            Ok(()) => {}
            Err(fs::TryLockError::WouldBlock) => return Err(Error::ExternalChange),
            Err(fs::TryLockError::Error(e)) => return Err(e.into()),
        }
        let stamp = FileStamp::of(&original)?;
        let permissions = original.metadata()?.permissions();
        if let Some(bytes) = contents {
            original.read_to_end(bytes)?;
        }
        Ok(Self {
            #[cfg(unix)]
            _original: original,
            #[cfg(windows)]
            _lease: lease,
            stamp,
            permissions,
        })
    }

    /// Recheck after locking. A writer may have opened the previous file
    /// just before another window replaced it.
    pub fn verify(&self, target: &Path) -> Result<()> {
        if FileStamp::entry(target).map_err(source_error)? != self.stamp {
            return Err(Error::ExternalChange);
        }
        Ok(())
    }
}

#[cfg(windows)]
fn windows_lease(target: &Path) -> Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, SetLastError},
        System::Threading::CreateMutexW,
    };
    let path = target
        .parent()
        .ok_or(Error::ExternalChange)?
        .canonicalize()?
        .join(target.file_name().ok_or(Error::ExternalChange)?);
    let key = digest(path.to_string_lossy().to_lowercase().as_bytes());
    let name: Vec<u16> = format!("Local\\VibeLogisim-write-{key}\0")
        .encode_utf16()
        .collect();
    // Only the object's existence matters. No ownership, wait, or mutex
    // release tied to a thread. Windows removes it with its last handle.
    let (raw, error) = unsafe {
        SetLastError(ERROR_SUCCESS);
        let raw = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        (raw, GetLastError())
    };
    if raw.is_null() {
        return Err(io::Error::from_raw_os_error(error as i32).into());
    }
    // SAFETY: the new, non-null handle belongs to us, including when
    // CreateMutexW opened an existing object.
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if error == ERROR_ALREADY_EXISTS {
        return Err(Error::ExternalChange);
    }
    Ok(handle)
}

pub(super) fn replace(
    temp: tempfile::NamedTempFile,
    target: &Path,
    expected: &str,
    in_place: bool,
    identity: Option<&FileStamp>,
) -> Result<(File, Option<FileStamp>)> {
    let mut current = Vec::new();
    let writer = FileReplacement::acquire(target, Some(&mut current))?;
    if identity.is_some_and(|required| required != &writer.stamp) {
        return Err(Error::ExternalChange);
    }
    if digest(&current) != expected {
        return Err(if in_place {
            Error::ExternalChange
        } else {
            Error::InvalidCommand("目标文件已存在或已经改变，请重新选择保存位置".into())
        });
    }
    temp.as_file().set_permissions(writer.permissions.clone())?;
    writer.verify(target)?;
    let written = temp.persist(target).map_err(|e| Error::Io(e.to_string()))?;
    Ok((written, Some(writer.stamp)))
}
