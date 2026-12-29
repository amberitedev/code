//! What went wrong with a file, in the shape of Effect's `PlatformError`. A copy until rsfx has it.

use std::{fmt, io, path::PathBuf, sync::Arc};

pub type Cause = Arc<dyn std::error::Error + Send + Sync>;

#[derive(Debug, Clone)]
pub struct PlatformError {
    pub reason: Reason,
}

#[derive(Debug, Clone)]
pub enum Reason {
    BadArgument(BadArgument),
    SystemError(SystemError),
}

#[derive(Debug, Clone)]
pub struct BadArgument {
    pub module: &'static str,
    pub method: &'static str,
    pub description: Option<String>,
    pub cause: Option<Cause>,
}

#[derive(Debug, Clone)]
pub struct SystemError {
    pub tag: SystemErrorTag,
    pub module: &'static str,
    pub method: &'static str,
    pub description: Option<String>,
    pub path_or_descriptor: Option<PathOrDescriptor>,
    pub cause: Option<Cause>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathOrDescriptor {
    Path(PathBuf),
    Descriptor(u64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SystemErrorTag {
    AlreadyExists,
    BadResource,
    Busy,
    DirectoryNotEmpty,
    InvalidData,
    NotFound,
    PermissionDenied,
    TimedOut,
    UnexpectedEof,
    Unknown,
    WouldBlock,
    WriteZero,
}

impl PlatformError {
    pub fn bad_argument(
        module: &'static str,
        method: &'static str,
        description: impl Into<String>,
    ) -> Self {
        Self {
            reason: Reason::BadArgument(BadArgument {
                module,
                method,
                description: Some(description.into()),
                cause: None,
            }),
        }
    }

    pub fn system_error(
        tag: SystemErrorTag,
        module: &'static str,
        method: &'static str,
        description: impl Into<String>,
    ) -> Self {
        Self {
            reason: Reason::SystemError(SystemError {
                tag,
                module,
                method,
                description: Some(description.into()),
                path_or_descriptor: None,
                cause: None,
            }),
        }
    }

    pub fn from_io(
        module: &'static str,
        method: &'static str,
        error: io::Error,
    ) -> Self {
        use SystemErrorTag as Tag;
        let tag = match error.kind() {
            _ if crate::is_held_elsewhere(&error) => Tag::Busy,
            io::ErrorKind::AlreadyExists => Tag::AlreadyExists,
            io::ErrorKind::NotFound => Tag::NotFound,
            // Windows: a name no file can have.
            io::ErrorKind::InvalidFilename if cfg!(windows) => Tag::NotFound,
            io::ErrorKind::PermissionDenied => Tag::PermissionDenied,
            io::ErrorKind::IsADirectory | io::ErrorKind::NotADirectory => {
                Tag::BadResource
            }
            io::ErrorKind::DirectoryNotEmpty => Tag::DirectoryNotEmpty,
            io::ErrorKind::InvalidData => Tag::InvalidData,
            io::ErrorKind::TimedOut => Tag::TimedOut,
            io::ErrorKind::UnexpectedEof => Tag::UnexpectedEof,
            io::ErrorKind::WouldBlock => Tag::WouldBlock,
            io::ErrorKind::WriteZero => Tag::WriteZero,
            _ => Tag::Unknown,
        };
        Self::system_error(tag, module, method, error.to_string())
            .with_cause(Arc::new(error))
    }

    pub fn with_path(mut self, path: impl Into<PathBuf>) -> Self {
        if let Reason::SystemError(error) = &mut self.reason {
            error.path_or_descriptor =
                Some(PathOrDescriptor::Path(path.into()));
        }
        self
    }

    pub fn with_cause(mut self, cause: Cause) -> Self {
        match &mut self.reason {
            Reason::BadArgument(error) => error.cause = Some(cause),
            Reason::SystemError(error) => error.cause = Some(cause),
        }
        self
    }

    /// `None` for a bad argument.
    pub fn tag(&self) -> Option<SystemErrorTag> {
        match &self.reason {
            Reason::BadArgument(_) => None,
            Reason::SystemError(error) => Some(error.tag),
        }
    }
}

impl fmt::Display for PlatformError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (module, method, description) = match &self.reason {
            Reason::BadArgument(error) => {
                write!(f, "BadArgument: ")?;
                (error.module, error.method, &error.description)
            }
            Reason::SystemError(error) => {
                write!(f, "{:?}: ", error.tag)?;
                (error.module, error.method, &error.description)
            }
        };
        write!(f, "{module}.{method}")?;
        if let Reason::SystemError(SystemError {
            path_or_descriptor: Some(PathOrDescriptor::Path(path)),
            ..
        }) = &self.reason
        {
            write!(f, " ({})", path.display())?;
        }
        if let Some(description) = description {
            write!(f, ": {description}")?;
        }
        Ok(())
    }
}

impl std::error::Error for PlatformError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        let cause = match &self.reason {
            Reason::BadArgument(error) => &error.cause,
            Reason::SystemError(error) => &error.cause,
        };
        cause.as_ref().map(|cause| &**cause as _)
    }
}
