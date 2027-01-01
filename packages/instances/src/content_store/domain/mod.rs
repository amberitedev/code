mod file_changes;

use super::StoreError;
pub use ::instances::paths::*;
pub(in crate::state::content_store) use file_changes::*;

pub(crate) fn validate_digest(
    hash: &str,
    length: usize,
) -> Result<(), StoreError> {
    if hash.len() != length
        || !hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(StoreError::InvalidHash);
    }
    Ok(())
}
