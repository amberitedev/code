//! A program without a desktop, such as a service, has a hidden window station and desktop that only
//! its own user can use. Windows ends every program that loads `user32.dll` without one, as Java does.
//! So each of its sandboxes gets a desktop of its own there. One that they share has little room, which
//! one of them could use up for all others, and their windows could send each other messages.

use anyhow::{Context, Result};
use uuid::Uuid;
use windows::{
    Win32::{
        Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE},
        Storage::FileSystem::READ_CONTROL,
        System::{
            StationsAndDesktops::{
                CloseDesktop, CreateDesktopW, DESKTOP_CREATEMENU,
                DESKTOP_CREATEWINDOW, DESKTOP_ENUMERATE, DESKTOP_HOOKCONTROL,
                DESKTOP_READOBJECTS, DESKTOP_WRITEOBJECTS,
                GetProcessWindowStation, GetUserObjectInformationW, HDESK,
                UOI_NAME,
            },
            Threading::GetCurrentProcess,
        },
        UI::WindowsAndMessaging::{
            WINSTA_ACCESSGLOBALATOMS, WINSTA_READATTRIBUTES,
        },
    },
    core::{PCWSTR, PWSTR},
};

use super::{
    appcontainer::grant_on_window_object,
    lock::Descriptor,
    sid::{Sid, wide},
};

/// All that a program does with its own windows. Nothing of ours is on this desktop.
const RIGHTS: u32 = READ_CONTROL.0
    | DESKTOP_READOBJECTS.0
    | DESKTOP_WRITEOBJECTS.0
    | DESKTOP_CREATEWINDOW.0
    | DESKTOP_CREATEMENU.0
    | DESKTOP_HOOKCONTROL.0
    | DESKTOP_ENUMERATE.0;

/// Windows deletes it once nobody has it open.
pub(super) struct Desktop {
    desktop: HDESK,
    name: Vec<u16>,
}

impl Desktop {
    /// `None` when this program has the desktop of the user, which every sandbox can use already.
    pub fn for_sandbox(identity: &Sid, label: &Sid) -> Result<Option<Self>> {
        let Some((station, station_name)) = hidden_station()? else {
            return Ok(None);
        };
        // Nothing starts without the atoms
        let rights = WINSTA_READATTRIBUTES | WINSTA_ACCESSGLOBALATOMS;
        grant_on_window_object(
            station,
            &identity.as_psid(),
            READ_CONTROL.0 | rights as u32,
        )
        .with_context(|| format!("sharing {station_name}"))?;
        // A sandbox needs both the person's entry and its label's to match. `OW` is the owner, which it
        // is too and who could change all this otherwise. The last part lets in what has low integrity,
        // as every sandbox has.
        let descriptor = Descriptor::new(format!(
            "D:P(A;;GA;;;{})(A;;{RIGHTS:#x};;;{})(A;;RC;;;OW)S:(ML;;NW;;;LW)",
            Sid::of_current_user()?.to_text()?,
            label.to_text()?,
        ))
        .context("building the permissions of a desktop")?;
        let name = format!("sandbox-{}", Uuid::now_v7());
        let desktop = unsafe {
            CreateDesktopW(
                PCWSTR(wide(&name).as_ptr()),
                PCWSTR::null(),
                None,
                Default::default(),
                RIGHTS,
                Some(&descriptor.attributes()),
            )
        }
        .context("making a desktop for a sandbox")?;
        Ok(Some(Self {
            desktop,
            name: wide(format!(r"{station_name}\{name}")),
        }))
    }

    /// For [`STARTUPINFOW`](windows::Win32::System::Threading::STARTUPINFOW).
    pub fn name(&mut self) -> PWSTR {
        PWSTR(self.name.as_mut_ptr())
    }

    /// Keeps it for as long as that process runs, which opens it itself only a while after its start.
    pub fn give_to(&self, process: HANDLE) -> Result<()> {
        let mut theirs = HANDLE::default();
        unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                HANDLE(self.desktop.0),
                process,
                &mut theirs,
                0,
                false,
                DUPLICATE_SAME_ACCESS,
            )
        }
        .context("giving a sandbox its desktop")
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        if let Err(err) = unsafe { CloseDesktop(self.desktop) } {
            tracing::warn!("unable to close the desktop of a sandbox: {err}");
        }
    }
}

/// The window station of this program with its name, unless it is the one that the user sees.
pub(super) fn hidden_station() -> Result<Option<(HANDLE, String)>> {
    let station = unsafe { GetProcessWindowStation() }
        .context("finding the window station")?;
    let station = HANDLE(station.0);
    let name = name_of(station).context("naming the window station")?;
    Ok((!name.eq_ignore_ascii_case("WinSta0")).then_some((station, name)))
}

/// Of a window station or a desktop.
pub(super) fn name_of(object: HANDLE) -> Result<String> {
    let mut name = [0u16; 128];
    unsafe {
        GetUserObjectInformationW(
            object,
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )?;
        Ok(PCWSTR(name.as_ptr()).to_string()?)
    }
}
