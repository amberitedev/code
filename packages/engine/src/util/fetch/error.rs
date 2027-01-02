use reqwest::StatusCode;

/// Why a download failed, as a sentence for the player. The technical cause is in the log.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum FetchError {
    #[error(
        "Could not reach {host}. Check the internet connection and try again."
    )]
    NotReached { host: String },
    #[error(
        "The connection to {host} was lost. Check the internet connection and try again."
    )]
    Lost { host: String },
    #[error(
        "{host} has a problem right now (error {status}). Try again in a few minutes."
    )]
    Down { host: String, status: u16 },
    #[error(
        "{host} does not give the file {file} (error {status}). It may be gone, so try another version."
    )]
    Refused {
        host: String,
        file: String,
        status: u16,
    },
}

impl FetchError {
    /// `error` happened while getting `url`.
    pub(crate) fn new(url: &str, error: &reqwest::Error) -> Self {
        tracing::warn!(url, ?error, "A download failed");
        let parsed = reqwest::Url::parse(url).ok();
        let host = parsed
            .as_ref()
            .and_then(reqwest::Url::host_str)
            .unwrap_or("the server")
            .to_owned();
        match error.status().map(|status| (status, status.as_u16())) {
            Some((
                StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS,
                status,
            )) => Self::Down { host, status },
            Some((code, status)) if code.is_client_error() => Self::Refused {
                host,
                file: parsed
                    .as_ref()
                    .and_then(|url| url.path_segments()?.next_back())
                    .unwrap_or_default()
                    .to_owned(),
                status,
            },
            Some((_, status)) => Self::Down { host, status },
            None if error.is_connect() => Self::NotReached { host },
            None => Self::Lost { host },
        }
    }
}
