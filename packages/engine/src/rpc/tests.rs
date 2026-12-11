use std::sync::Arc;

use futures::StreamExt;
use rsfx::rpc::{
    RpcClient, RpcContext, RpcError, RpcSerialization, RpcServer, serve_socket,
};
use rsfx::schema::Uint8Array;
use rsfx::socket::Socket;

use super::engine_rpcs::{
    AddInstanceUploadChunk, FinalizeInstanceUpload, GetInstance, ListInstances,
    OpenInstanceUpload, ReadInstanceFile,
};
use super::{EngineError, EngineRpcs};
use crate::access::{Access, BoxFuture, Caller};
use crate::state::tests::{add_instance, engine};

rsfx::import!({ Forbidden, UploadScope } from "@amberite/contracts/engine");

/// Lets in its one user, on the instance `allowed` only.
struct OneInstance {
    allowed: &'static str,
}

impl Access for OneInstance {
    fn caller<'a>(
        &'a self,
        _: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>> {
        Box::pin(async {
            Ok(Caller::Session {
                id: "session".into(),
                user_id: "user".into(),
                owner: false,
            })
        })
    }

    fn require<'a>(
        &'a self,
        _: &'a Caller,
        instance: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>> {
        Box::pin(async move {
            if instance == Some(self.allowed) {
                Ok(())
            } else {
                Err(Forbidden {
                    message: "not yours".into(),
                }
                .into())
            }
        })
    }
}

/// A client of the engine on `dir`, served over NDJSON as the hosts serve it.
async fn client(
    dir: &std::path::Path,
    instances: &[&str],
) -> RpcClient<EngineRpcs> {
    let engine = engine(dir.to_path_buf()).await;
    for id in instances {
        add_instance(&engine, id, id).await;
    }
    let server = super::handlers(
        RpcServer::builder::<EngineRpcs>(),
        engine,
        Arc::new(OneInstance { allowed: "mine" }),
    )
    .build()
    .unwrap();
    let (ours, theirs) = tokio::io::duplex(1 << 20);
    tokio::spawn(serve_socket(
        server,
        Socket::from_stream(theirs),
        RpcSerialization::Ndjson,
    ));
    RpcClient::socket(Socket::from_stream(ours), RpcSerialization::Ndjson)
}

#[tokio::test]
async fn access_decides_what_a_caller_sees() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine", "theirs"]).await;

    let listed = client.call(ListInstances).await.unwrap();
    let ids: Vec<_> = listed.iter().map(|instance| &instance.id).collect();
    assert_eq!(ids, ["mine"]);
    let refused = client
        .call(GetInstance {
            id: "theirs".into(),
        })
        .await;
    assert!(
        matches!(refused, Err(RpcError::Failure(EngineError::Forbidden(_)))),
        "{refused:?}"
    );
}

#[tokio::test]
async fn an_upload_arrives_in_chunks_and_reads_back() {
    let dir = tempfile::tempdir().unwrap();
    let client = client(dir.path(), &["mine"]).await;
    let upload = client
        .call(OpenInstanceUpload {
            instance_id: "mine".into(),
            scope: UploadScope::Files,
        })
        .await
        .unwrap();
    let chunk = |offset: u64, bytes: &[u8]| AddInstanceUploadChunk {
        instance_id: "mine".into(),
        upload_id: upload.upload_id.clone(),
        path: "config/notes.txt".into(),
        offset,
        bytes: Uint8Array(bytes.to_vec()),
    };

    client.call(chunk(0, b"stale")).await.unwrap();
    // Offset 0 starts the file over, as a retried upload does.
    client.call(chunk(0, b"hello ")).await.unwrap();
    let skipped = client.call(chunk(100, b"!")).await;
    assert!(
        matches!(skipped, Err(RpcError::Failure(EngineError::Conflict(_)))),
        "{skipped:?}"
    );
    client.call(chunk(6, b"world")).await.unwrap();
    client
        .call(FinalizeInstanceUpload {
            instance_id: "mine".into(),
            upload_id: upload.upload_id.clone(),
        })
        .await
        .unwrap();

    let read: Vec<u8> = client
        .stream(ReadInstanceFile {
            instance_id: "mine".into(),
            path: "config/notes.txt".into(),
        })
        .flat_map(|chunk| futures::stream::iter(chunk.unwrap().0))
        .collect()
        .await;
    assert_eq!(read, b"hello world");
}
