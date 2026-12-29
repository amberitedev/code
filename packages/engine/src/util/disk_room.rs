//! What a Core allows an archive and a write: our limits on [`copal_files::archive`], and the disk
//! space it keeps free.

use copal_files::archive::Limits;
use shared::disk::label;
/// What Core may still write on the disk at a path: its free space less the margin it keeps.
pub use shared::disk::room;

rsfx::import!({
    DISK_MARGIN_BYTES, MAX_ARCHIVE_ENTRIES, MAX_COMPRESSION_RATIO
} from "@amberite/contracts/limits");

pub const LIMITS: Limits = Limits {
    max_entries: MAX_ARCHIVE_ENTRIES as usize,
    max_ratio: MAX_COMPRESSION_RATIO as u64,
};

/// Something does not fit in the disk's free space less what Core keeps free.
#[derive(Debug, thiserror::Error)]
#[error(
    "There is not enough disk space on the Core for {what}{}. The Core keeps {} free.",
    needed.map(|needed| format!(": it needs about {} and {} can be used", label(needed), label(*room))).unwrap_or_default(),
    label(DISK_MARGIN_BYTES as u64)
)]
pub struct NoRoom {
    /// What did not fit, such as "the pack" or "the upload".
    pub what: String,
    /// How much it needs, when that is known before writing.
    pub needed: Option<u64>,
    /// What Core could write.
    pub room: u64,
}

impl NoRoom {
    /// Refuse `what` unless `needed` bytes fit in `room`.
    pub fn check(what: &str, needed: u64, room: u64) -> Result<(), Self> {
        if needed > room {
            return Err(Self {
                what: what.to_owned(),
                needed: Some(needed),
                room,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_room_says_what_is_needed_and_what_can_be_used() {
        const GB: u64 = 1024 * 1024 * 1024;
        assert!(NoRoom::check("the pack", GB, GB).is_ok());
        assert_eq!(
            NoRoom::check("the pack", 2 * GB, GB)
                .unwrap_err()
                .to_string(),
            "There is not enough disk space on the Core for the pack: it needs about 2.0 GB and 1.0 GB can be used. The Core keeps 256 MB free."
        );
    }
}
