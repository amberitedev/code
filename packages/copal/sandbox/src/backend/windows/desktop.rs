//! A program without a desktop, such as a service, has a hidden window station and desktop that only
//! its own user can use. Windows ends every program that loads `user32.dll` without them, as Java does.

use anyhow::{Context, Result};
use windows::{
    Win32::{
        Foundation::HANDLE,
        Security::PSID,
        Storage::FileSystem::READ_CONTROL,
        System::{
            StationsAndDesktops::{
                DESKTOP_CREATEWINDOW, DESKTOP_READOBJECTS,
                DESKTOP_WRITEOBJECTS, GetProcessWindowStation,
                GetThreadDesktop, GetUserObjectInformationW, UOI_NAME,
            },
            Threading::GetCurrentThreadId,
        },
        UI::WindowsAndMessaging::{
            WINSTA_ACCESSGLOBALATOMS, WINSTA_READATTRIBUTES,
        },
    },
    core::PCWSTR,
};

use super::appcontainer::grant_on_window_object;

/// Lets sandboxes with this identity use the hidden desktop of this program. `false` when it has the
/// one of the user, which every sandbox can use already.
pub fn share_hidden_desktop(identity: &PSID) -> Result<bool> {
    let station = unsafe { GetProcessWindowStation() }
        .context("finding the window station")?;
    let station = HANDLE(station.0);
    let mut name = [0u16; 128];
    unsafe {
        GetUserObjectInformationW(
            station,
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )
    }
    .context("reading the name of the window station")?;
    let name = unsafe { PCWSTR(name.as_ptr()).to_string() }?;
    if name.eq_ignore_ascii_case("WinSta0") {
        return Ok(false);
    }

    let desktop = unsafe { GetThreadDesktop(GetCurrentThreadId()) }
        .context("finding the desktop")?;
    let station_rights = WINSTA_READATTRIBUTES | WINSTA_ACCESSGLOBALATOMS;
    let desktop_rights =
        DESKTOP_READOBJECTS.0 | DESKTOP_WRITEOBJECTS.0 | DESKTOP_CREATEWINDOW.0;
    for (object, rights) in [
        (station, station_rights as u32),
        (HANDLE(desktop.0), desktop_rights),
    ] {
        grant_on_window_object(object, identity, READ_CONTROL.0 | rights)
            .with_context(|| format!("sharing the desktop of {name}"))?;
    }
    Ok(true)
}
