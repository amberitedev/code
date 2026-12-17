//! Serves `SaveExternalFile` and `SaveInstanceFileAs` of `crate::local_api::endpoints::ops`: saves
//! to a path the person picked outside the App.

use crate::state::Desktop;
use std::{sync::Arc, time::Duration};

use crate::local_api::api_error;
use axum::{Router, extract::State, http::StatusCode};
use contracts::{
    ApiError, ErrorCode,
    server::{Mount, Req},
};
use tauri_plugin_http::reqwest;
use tokio::io::AsyncWriteExt;

use crate::local_api::{
    AppState,
    endpoints::ops::{ExternalSave, SaveExternalFile, SaveInstanceFileAs},
    ops::Ops,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .endpoint::<SaveExternalFile, _, _>(save_external_file)
        .endpoint::<SaveInstanceFileAs, _, _>(save_instance_file_as)
}

async fn save_external_file(
    State(engine): State<Desktop>,
    State(ops): State<Arc<Ops>>,
    Req { body, .. }: Req<SaveExternalFile>,
) -> Result<StatusCode, ApiError> {
    let url = url::Url::parse(&body.url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or_else(|| {
            ApiError::new(ErrorCode::InvalidInput, "Unsupported download URL")
        })?;
    engine::instance::check_save_destination(&engine, &body.path)
        .await
        .map_err(api_error)?;
    ops.start(body.op.clone(), |op| async move {
        op.until_cancelled(download(url, body)).await
    })
}

async fn download(url: url::Url, save: ExternalSave) -> Result<(), ApiError> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(save_failed)?;
    let mut request = client.get(url);
    for (name, value) in save.headers {
        request = request.header(name, value);
    }
    let mut response = request.send().await.map_err(save_failed)?;
    let status = response.status();
    if !status.is_success() {
        return Err(save_failed(format!("the server answered {status}")));
    }
    let parent = save.path.parent().ok_or_else(|| {
        ApiError::new(ErrorCode::InvalidInput, "Invalid save destination")
    })?;
    let (file, temporary) = tempfile::NamedTempFile::new_in(parent)
        .map_err(save_failed)?
        .into_parts();
    let mut file = tokio::fs::File::from_std(file);
    while let Some(chunk) = response.chunk().await.map_err(save_failed)? {
        file.write_all(&chunk).await.map_err(save_failed)?;
    }
    file.flush().await.map_err(save_failed)?;
    file.sync_all().await.map_err(save_failed)?;
    drop(file);
    temporary
        .persist(&save.path)
        .map_err(|error| save_failed(error.error))?;
    Ok(())
}

fn save_failed(error: impl std::fmt::Display) -> ApiError {
    ApiError::new(ErrorCode::ExternalSaveFailed, error.to_string())
}

async fn save_instance_file_as(
    State(engine): State<Desktop>,
    State(ops): State<Arc<Ops>>,
    Req { body, .. }: Req<SaveInstanceFileAs>,
) -> Result<StatusCode, ApiError> {
    ops.start(body.op, |_| async move {
        engine::instance::save_instance_file_as(
            &engine,
            &body.instance_id,
            &body.path,
            &body.destination,
        )
        .await
        .map_err(api_error)
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use axum::routing::get;

    use super::*;

    async fn save(
        url: String,
        path: std::path::PathBuf,
    ) -> Result<(), ApiError> {
        let save = ExternalSave {
            op: "save".into(),
            path,
            url,
            headers: HashMap::new(),
        };
        download(url::Url::parse(&save.url).unwrap(), save).await
    }

    #[tokio::test]
    async fn an_unreachable_server_fails_with_external_save_failed() {
        let dir = tempfile::tempdir().unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/backup.zip", closed.local_addr().unwrap());
        drop(closed);

        let saved = save(url, dir.path().join("backup.zip")).await;

        assert_eq!(saved.unwrap_err().error, ErrorCode::ExternalSaveFailed);
    }

    #[tokio::test]
    async fn a_refused_download_saves_nothing() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = Router::new().route(
            "/backup.zip",
            get(|| async { (StatusCode::UNAUTHORIZED, "expired") }),
        );
        tokio::spawn(async move { axum::serve(listener, server).await });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.zip");

        let saved =
            save(format!("http://{address}/backup.zip"), path.clone()).await;

        assert_eq!(saved.unwrap_err().error, ErrorCode::ExternalSaveFailed);
        assert!(!path.exists());
    }
}
