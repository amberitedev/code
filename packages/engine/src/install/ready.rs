//! Gets every file of a plan onto this PC, before anything in the instance changes.
#![allow(dead_code, reason = "the installs move over one by one")]

use std::collections::HashMap;

use ::instances::apply::Ready;

/// The files an install got, by SHA-1. The library keeps those it downloaded until the install is over.
#[derive(Debug, Default)]
pub(crate) struct ReadyFiles(HashMap<String, Ready>);
