tokio::task_local! {
    /// Set while a workflow's install step runs: content checks let the install change the
    /// instance it is installing, and downloads wait out the local API rate limit.
    pub(crate) static CURRENT_INSTALL: ();
}
