use super::StoreError;
pub use crate::paths::*;

pub fn validate_digest(hash: &str, length: usize) -> Result<(), StoreError> {
    if hash.len() != length
        || !hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(StoreError::InvalidHash);
    }
    Ok(())
}
