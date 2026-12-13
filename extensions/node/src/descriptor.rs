//! Optional descriptor provider installed by the filesystem extension.
use std::{fs::File, io};
use tuki_core::{
    state,
    values::{Ctx, Result},
};

pub struct DescriptorProvider(pub for<'a> fn(Ctx<'a>, u32) -> Result<File>);

pub fn duplicate(ctx: Ctx<'_>, fd: u32) -> Result<File> {
    if fd <= 2 {
        return standard(fd).map_err(|e| crate::uv::throw_context(ctx, &e, "spawn", None, None));
    }
    let provider = state::with_state(ctx, |state| {
        Ok(state.get::<DescriptorProvider>().ok().map(|p| p.0))
    })?;
    if let Some(provider) = provider {
        return provider(ctx, fd);
    }
    #[cfg(unix)]
    let error = io::Error::from_raw_os_error(libc::EBADF);
    #[cfg(not(unix))]
    let error = io::Error::from_raw_os_error(6);
    Err(crate::uv::throw_context(ctx, &error, "spawn", None, None))
}
pub(crate) fn standard(fd: u32) -> io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::fd::AsFd;
        Ok(File::from(match fd {
            0 => io::stdin().as_fd().try_clone_to_owned()?,
            1 => io::stdout().as_fd().try_clone_to_owned()?,
            2 => io::stderr().as_fd().try_clone_to_owned()?,
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        }))
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsHandle;
        Ok(File::from(match fd {
            0 => io::stdin().as_handle().try_clone_to_owned()?,
            1 => io::stdout().as_handle().try_clone_to_owned()?,
            2 => io::stderr().as_handle().try_clone_to_owned()?,
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        }))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = fd;
        Err(io::ErrorKind::Unsupported.into())
    }
}
