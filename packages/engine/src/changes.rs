//! What a write tells whoever watches: the instances' notices, and those of their shares.

mod shares;

pub use self::shares::{ShareChange, share, shared, shares, shares_untold};
pub use ::instances::changes::*;
