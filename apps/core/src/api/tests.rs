//! Calls as the App and the CLI make them: dangerous actions, sessions, servers, their streams
//! and their files, against a real router and an in-memory database.

use std::{net::IpAddr, sync::Arc};

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use engine::install::stub::{self, Install};
use futures::StreamExt;
use http_body_util::BodyExt;
use rsfx::rpc::{CallOptions, RpcClient, RpcError};
use serde_json::json;
use tower::ServiceExt;

use super::{CoreState, router};
use crate::{
    CoreRpcs,
    access::{
        self, CoreAccess, Peer,
        local::Local,
        now, sessions,
        tickets::test_support::{Signer, claims},
    },
    core_rpcs::*,
    daemon::{folders, paths::Paths},
    db,
    servers::{ServerError, Servers},
    update::Updater,
};

rsfx::import!({
    Action, BackupStatus, LinkedPackState, OperationState, OperationType,
    PowerAction, ServerState,
} from "@amberite/contracts/core");
rsfx::import!({ BulkUpdateContent, Instance, InstanceInstallStage, ReleaseChannel } from "@amberite/contracts/engine");

type Client = RpcClient<CoreRpcs>;

/// Whether `result` failed with `variant` of its RPC's error.
macro_rules! refused {
    ($result:expr, $error:ident :: $variant:ident) => {{
        let result = $result;
        assert!(
            matches!(result, Err(RpcError::Failure($error::$variant(_)))),
            "{result:?}"
        );
    }};
}

struct Core {
    _dir: tempfile::TempDir,
    state: Arc<CoreState>,
    router: Router,
    signer: Signer,
    core_id: String,
    server: String,
}

/// A Core owned by `owner`, with one server.
async fn core() -> Core {
    core_with_backend(None).await
}

/// [`core`], with its engine calling the backend at `backend` as the Core.
async fn core_with_backend(backend: Option<&str>) -> Core {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path());
    folders::create(&paths, None).unwrap();
    let sql = db::open(&paths.database()).await.unwrap();
    let engine = crate::daemon::start_engine(&paths, backend, sql.clone())
        .await
        .unwrap();
    if let Some(backend) = backend {
        engine
            .sessions
            .set_backend_session(Some(engine::BackendSession {
                base_url: backend.parse().unwrap(),
                bearer: "amc_key".into(),
                kind: engine::BackendSessionKind::CoreKey,
            }));
    }
    let db = sql.pool().clone();
    let core_id = db::core_id(&db).await.unwrap();
    sqlx::query("UPDATE core SET owner_user_id = 'owner'")
        .execute(&db)
        .await
        .unwrap();
    let servers = Servers::open(
        paths.clone(),
        db.clone(),
        Arc::clone(&engine),
        Some(std::net::Ipv4Addr::LOCALHOST.into()),
    )
    .await
    .unwrap();
    let server = servers.create("A").await.unwrap().id;
    let signer = Signer::new("k1");
    let keys = access::keys::load(db.clone(), None).await.unwrap();
    keys.set(&signer.public_keys()).await;
    let backups = crate::backups::Backups::open(
        servers.paths().clone(),
        db.clone(),
        Arc::clone(&servers),
        engine.pool().reactivity().clone(),
    )
    .await
    .unwrap();
    let storage = Arc::new(crate::storage::Storage::new(
        db.clone(),
        paths.clone(),
        core_id.clone(),
        backend.map(Into::into),
        false,
        Arc::new(tokio::sync::Notify::new()),
    ));
    let update = Arc::new(Updater::new(
        paths,
        db.clone(),
        crate::network::http().build().unwrap(),
        String::new(),
    ));
    let state = Arc::new(CoreState {
        servers,
        engine,
        access: Arc::new(CoreAccess::new(db.clone(), keys)),
        network: Arc::new(crate::network::forward::Network::off(db.clone())),
        db,
        backups,
        update,
        storage,
        consoles: Arc::default(),
    });
    Core {
        _dir: dir,
        router: router(Arc::clone(&state), &super::rpcs(&state).unwrap())
            .unwrap(),
        state,
        signer,
        core_id,
        server,
    }
}

impl Core {
    fn ticket(&self, user: &str) -> String {
        self.signer.sign(&claims(user, &self.core_id, now()))
    }

    async fn sign_in(&self, user: &str) -> String {
        sessions::sign_in(
            &self.state.db,
            &self.state.access.keys,
            &self.ticket(user),
            "Laptop",
            now(),
        )
        .await
        .unwrap()
        .token
    }

    /// A socket of RPCs as the session `token`, as the App opens over Connect.
    async fn client(&self, token: &str) -> Client {
        rpc_socket(&self.router, Some(token)).await.unwrap()
    }

    /// A socket of RPCs as the CLI on the local socket opens it.
    async fn local(&self) -> Client {
        let local = self.router.clone().layer(axum::Extension(Local));
        rpc_socket(&local, None).await.unwrap()
    }

    /// The owner's fresh ticket, as a dangerous call carries it.
    fn ticketed(&self) -> CallOptions {
        CallOptions::default()
            .header(shared::TICKET_HEADER, self.ticket("owner"))
    }

    /// A `/files` route with a session token and a `Range`, unread.
    async fn file(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        range: Option<&str>,
        body: Body,
    ) -> axum::response::Response {
        let mut request = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            request =
                request.header("authorization", format!("Bearer {token}"));
        }
        if let Some(range) = range {
            request = request.header("range", range);
        }
        if method == "POST" {
            request =
                request.header("content-type", "application/octet-stream");
        }
        self.router
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap()
    }

    async fn count(&self, sql: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
            .fetch_one(&self.state.db)
            .await
            .unwrap()
    }

    /// A session of `user`'s that is not the owner, made here since sign-in refuses them.
    async fn stranger(&self) -> Client {
        use sha2::{Digest, Sha256};

        sqlx::query(
            "INSERT INTO sessions (id, token_hash, user_id, device_name, created_at, \
             last_used_at, expires_at) VALUES ('theirs', ?1, 'stranger', 'Phone', ?2, ?2, ?2 + 3600)",
        )
        .bind(Sha256::digest(b"stranger").to_vec())
        .bind(now())
        .execute(&self.state.db)
        .await
        .unwrap();
        self.client("stranger").await
    }
}

/// The App on this computer joins at 127.0.0.1, which nobody else could.
#[tokio::test]
async fn an_app_on_this_computer_is_told_so() {
    let core = core().await;
    let token = core.sign_in("owner").await;
    let from = async |ip: IpAddr| {
        let router = core.router.clone().layer(axum::Extension(Peer(ip)));
        let client: Client = rpc_socket(&router, Some(&token)).await.unwrap();
        servers(&client).await[0].net.on_this_computer
    };
    let cli = core.local().await;
    assert!(servers(&cli).await[0].net.on_this_computer);
    let own = connect::public_ip::local_ipv4().expect("a network");
    assert!(from(own.into()).await);
    assert!(!from("192.0.2.7".parse().unwrap()).await);

    let properties = core
        .state
        .servers
        .paths()
        .server(&core.server)
        .join("server.properties");
    std::fs::write(properties, "server-ip=192.0.2.1\n").unwrap();
    assert!(!from(own.into()).await, "it listens at that address alone");
}

/// Every server now, as `WatchServers` first answers.
async fn servers(client: &Client) -> Vec<Server> {
    client
        .stream(WatchServers {})
        .next()
        .await
        .unwrap()
        .unwrap()
}

/// The server's backups now, as `WatchBackups` first answers.
async fn backups(client: &Client, server: &str) -> BackupsQueue {
    client
        .stream(WatchBackups {
            server_id: server.into(),
        })
        .next()
        .await
        .unwrap()
        .unwrap()
}

rsfx::import!({ BackupsQueue, Server } from "@amberite/contracts/core");

fn activity() -> ListActivity {
    ListActivity {
        server_id: None,
        users: None,
        actions: None,
        limit: None,
        offset: None,
        order: None,
        from: None,
        to: None,
    }
}

async fn body(response: axum::response::Response) -> bytes::Bytes {
    response.into_body().collect().await.unwrap().to_bytes()
}

#[tokio::test]
async fn servers_wait_for_the_eula_and_every_call_for_a_session() {
    let core = core().await;
    let server = core.server.clone();
    let owner = core.client(&core.sign_in("owner").await).await;

    assert!(!servers(&owner).await[0].eula_accepted);
    refused!(
        owner
            .call(SetPower {
                server_id: server.clone(),
                action: PowerAction::Start,
            })
            .await,
        SetPowerError::EulaNotAccepted
    );
    let create = || CreateServer { name: "B".into() };
    refused!(
        owner.call(create()).await,
        CreateServerError::EulaNotAccepted
    );
    owner.call(AcceptEula {}).await.unwrap();
    assert!(servers(&owner).await[0].eula_accepted);

    owner.call(create()).await.unwrap();
    let page = owner.call(activity()).await.unwrap();
    assert!(matches!(page.entries[0].action, Action::ServerCreated {}));
    assert_eq!(servers(&owner).await.len(), 2);

    refused!(
        core.client("").await.call(activity()).await,
        ListActivityError::SessionEnded
    );
    // A socket that brings a session the Core does not know never opens.
    assert_eq!(
        rpc_socket::<CoreRpcs>(&core.router, Some("forged"))
            .await
            .err(),
        Some(StatusCode::UNAUTHORIZED)
    );
}

/// A rename reaches every screen that lists servers, through `WatchServers`.
#[tokio::test]
async fn watching_servers_sees_a_rename() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let mut watch = owner.stream(WatchServers {});
    assert_eq!(watch.next().await.unwrap().unwrap()[0].name, "A");
    owner
        .call(EditServer {
            server_id: core.server.clone(),
            name: Some("Survival".into()),
            update_channel: None,
        })
        .await
        .unwrap();
    assert_eq!(watch.next().await.unwrap().unwrap()[0].name, "Survival");
}

#[tokio::test]
async fn ending_the_session_ends_its_streams() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let mut watch = owner.stream(WatchServers {});
    watch.next().await.unwrap().unwrap();
    owner.call(SignOut {}).await.unwrap();
    let ended = watch.next().await.unwrap();
    assert!(
        matches!(
            ended,
            Err(RpcError::Failure(WatchServersError::SessionEnded(_)))
        ),
        "{ended:?}"
    );
}

#[tokio::test]
async fn dangerous_calls_need_a_fresh_ticket_of_the_owner() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let server = || core.server.clone();

    refused!(owner.call(Unpair {}).await, UnpairError::FreshTicketNeeded);
    refused!(
        owner
            .call(RevokeSession {
                session_id: "other".into(),
            })
            .await,
        RevokeSessionError::FreshTicketNeeded
    );
    refused!(
        owner
            .call(InstallUpdate {
                allow_downgrade: None,
                retry: None,
            })
            .await,
        InstallUpdateError::FreshTicketNeeded
    );
    refused!(
        owner.call(RollBack {}).await,
        RollBackError::FreshTicketNeeded
    );
    refused!(
        owner
            .call(DeleteBackups {
                server_id: server(),
                backup_ids: vec!["backup".into()],
            })
            .await,
        DeleteBackupsError::FreshTicketNeeded
    );
    refused!(
        owner
            .call(RestoreBackup {
                server_id: server(),
                backup_id: "backup".into(),
            })
            .await,
        RestoreBackupError::FreshTicketNeeded
    );

    let delete = || DeleteServer {
        server_id: server(),
    };
    refused!(
        owner.call(delete()).await,
        DeleteServerError::FreshTicketNeeded
    );
    let stranger = CallOptions::default()
        .header(shared::TICKET_HEADER, core.ticket("stranger"));
    refused!(
        owner.call_with(delete(), stranger).await,
        DeleteServerError::FreshTicketNeeded
    );
    let ticket = core.ticket("owner");
    let options =
        || CallOptions::default().header(shared::TICKET_HEADER, &ticket);
    owner.call_with(delete(), options()).await.unwrap();
    assert!(!core.state.servers.paths().server(&core.server).exists());
    refused!(
        owner.call_with(delete(), options()).await,
        DeleteServerError::FreshTicketNeeded
    );
}

#[tokio::test]
async fn sessions_are_revoked_and_signed_out() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let stranger = core.stranger().await;

    refused!(
        stranger.call(ListSessions {}).await,
        ListSessionsError::Forbidden
    );
    assert_eq!(owner.call(ListSessions {}).await.unwrap().len(), 2);

    // Ending another device's session needs a fresh ticket, even one of the owner's own.
    let phone = core.client(&core.sign_in("owner").await).await;
    let phone_id = phone
        .call(ListSessions {})
        .await
        .unwrap()
        .into_iter()
        .find(|session| session.current)
        .unwrap()
        .id;
    let revoke = || RevokeSession {
        session_id: phone_id.clone(),
    };
    refused!(
        owner.call(revoke()).await,
        RevokeSessionError::FreshTicketNeeded
    );
    owner.call_with(revoke(), core.ticketed()).await.unwrap();
    refused!(
        phone.call(ListSessions {}).await,
        ListSessionsError::SessionEnded
    );

    // One's own session needs no ticket.
    owner.call(SignOut {}).await.unwrap();
    refused!(
        owner.call(ListSessions {}).await,
        ListSessionsError::SessionEnded
    );
    assert_eq!(
        core.count(
            "SELECT COUNT(*) FROM activity WHERE action = 'SessionRevoked'"
        )
        .await,
        2
    );
}

#[tokio::test]
async fn sign_in_answers_with_a_session() {
    let core = core().await;
    let anyone = core.client("").await;
    let signed = anyone
        .call(SignIn {
            ticket: core.ticket("owner"),
            device_name: "Phone".into(),
        })
        .await
        .unwrap();
    let sessions = core
        .client(&signed.token)
        .await
        .call(ListSessions {})
        .await
        .unwrap();
    assert_eq!(sessions[0].user.name, "owner name");
    refused!(
        anyone
            .call(SignIn {
                ticket: core.ticket("stranger"),
                device_name: "Phone".into(),
            })
            .await,
        SignInError::SignInRefused
    );
}

#[tokio::test]
async fn sign_ins_are_limited_per_address() {
    let core = core().await;
    let address = "203.0.113.5".parse().unwrap();
    for _ in 0..10 {
        assert!(core.state.access.allow_sign_in(address));
    }
    assert!(!core.state.access.allow_sign_in(address));
    assert!(
        core.state
            .access
            .allow_sign_in("203.0.113.6".parse().unwrap())
    );
}

/// Server ids that name a folder outside the Core's: one that climbs out, and an absolute one.
/// Each would land in `outside` under the test's folder.
fn escaping_ids(core: &Core) -> Vec<String> {
    let absolute = core._dir.path().join("outside").display().to_string();
    vec!["../outside".into(), absolute]
}

#[tokio::test]
async fn a_server_id_that_names_no_server_is_not_found() {
    let core = core().await;
    let token = core.sign_in("owner").await;
    let owner = core.client(&token).await;
    for id in escaping_ids(&core) {
        refused!(
            owner
                .call(GetProperties {
                    server_id: id.clone(),
                })
                .await,
            GetPropertiesError::ServerNotFound
        );
        let first = owner
            .stream(WatchConsole {
                server_id: id.clone(),
            })
            .next()
            .await
            .unwrap();
        assert!(
            matches!(
                first,
                Err(RpcError::Failure(WatchConsoleError::ServerNotFound(_)))
            ),
            "{first:?}"
        );
        let encoded = id
            .replace('%', "%25")
            .replace('/', "%2F")
            .replace('\\', "%5C")
            .replace(':', "%3A");
        let response = core
            .file(
                "POST",
                &format!("/files/servers/{encoded}/modpack"),
                Some(&token),
                None,
                Body::from("not a pack"),
            )
            .await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{id}");
    }
    assert!(
        !core._dir.path().join("outside").exists(),
        "nothing was written outside the Core's folders"
    );
}

#[tokio::test]
async fn console_lines_stream_from_the_last_ones() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let run_folder = core.state.servers.paths().minecraft(&core.server);
    let log = copal_run::Output::file(&run_folder);
    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::write(&log, "[Server thread/INFO]: Done\n").unwrap();
    let mut console = owner.stream(WatchConsole {
        server_id: core.server.clone(),
    });
    let done = console.next().await.unwrap().unwrap();
    assert_eq!(done.text, "[Server thread/INFO]: Done");
    // A line read again, as after the App signs in again, keeps its number, so the App skips it.
    let mut again = owner.stream(WatchConsole {
        server_id: core.server.clone(),
    });
    assert_eq!(again.next().await.unwrap().unwrap(), done);
    // Minecraft prints what a command changed by itself, but not every answer.
    let kicked = "[Server thread/INFO]: [Rcon: Kicked Bob]";
    std::fs::write(&log, format!("[Server thread/INFO]: Done\n{kicked}\n"))
        .unwrap();
    for answer in ["Kicked Bob", "§6There are §c0§6 players\n"] {
        core.state.consoles.answered(&core.server, answer.into());
    }
    assert_eq!(console.next().await.unwrap().unwrap().text, kicked);
    let answer = console.next().await.unwrap().unwrap().text;
    assert!(
        answer.ends_with("[Server thread/INFO]: There are 0 players"),
        "{answer}"
    );
    refused!(
        owner
            .call(SendCommand {
                server_id: core.server.clone(),
                command: "say hi\nop me".into(),
            })
            .await,
        SendCommandError::InvalidInput
    );
}

#[tokio::test]
async fn restores_need_the_owners_fresh_ticket_and_files_the_session() {
    let core = core().await;
    let server = core.server.clone();
    let token = core.sign_in("owner").await;
    let owner = core.client(&token).await;

    let backup = owner
        .call(CreateBackup {
            server_id: server.clone(),
            name: "First".into(),
        })
        .await
        .unwrap()
        .backup_id;
    let operation =
        crate::backups::records::operations(&core.state.db, &server)
            .await
            .unwrap()[0]
            .id;
    core.state.backups.wait(operation).await.unwrap();
    let listed = backups(&owner, &server).await;
    assert_eq!(listed.backups[0].status, BackupStatus::Done);
    assert_eq!(
        listed.backups[0].history[0].state,
        OperationState::Completed
    );

    // The whole server downloads as it is, copied as a backup is.
    let world = core
        .file(
            "GET",
            &format!("/files/servers/{server}/world"),
            Some(&token),
            None,
            Body::empty(),
        )
        .await;
    assert_eq!(world.status(), StatusCode::OK);

    let restore = || RestoreBackup {
        server_id: server.clone(),
        backup_id: backup.clone(),
    };
    refused!(
        owner.call(restore()).await,
        RestoreBackupError::FreshTicketNeeded
    );
    owner.call_with(restore(), core.ticketed()).await.unwrap();

    // Files take the session, as every call does, and a `Range`.
    let download = format!("/files/servers/{server}/backups/{backup}");
    let get =
        |token, range| core.file("GET", &download, token, range, Body::empty());
    assert_eq!(get(None, None).await.status(), StatusCode::UNAUTHORIZED);
    let whole = get(Some(&token), None).await;
    assert_eq!(whole.status(), StatusCode::PARTIAL_CONTENT);
    let size = body(whole).await.len();
    let part = get(Some(&token), Some("bytes=0-1")).await;
    assert_eq!(
        part.headers()["content-range"],
        format!("bytes 0-1/{size}").as_str()
    );
    assert_eq!(&body(part).await[..], b"PK", "a zip");
    let past = get(Some(&token), Some(&format!("bytes={size}-"))).await;
    assert_eq!(past.status(), StatusCode::RANGE_NOT_SATISFIABLE);

    core.state
        .backups
        .wait(
            // The restore, not the backup it makes of the world first.
            crate::backups::records::operations(&core.state.db, &server)
                .await
                .unwrap()
                .iter()
                .find(|op| op.kind == crate::backups::records::OpKind::Restore)
                .unwrap()
                .id,
        )
        .await
        .unwrap();
    // A backup's history reads newest first, so the restore shows over its creation.
    let listed = backups(&owner, &server).await;
    let restored = listed
        .backups
        .iter()
        .find(|listed| listed.id == backup)
        .unwrap();
    assert_eq!(restored.history[0].operation_type, OperationType::Restore);
    assert_eq!(restored.history[1].operation_type, OperationType::Create);
    let delete = || DeleteBackups {
        server_id: server.clone(),
        backup_ids: vec![backup.clone()],
    };
    refused!(
        owner.call(delete()).await,
        DeleteBackupsError::FreshTicketNeeded
    );
    owner.call_with(delete(), core.ticketed()).await.unwrap();
}

#[tokio::test]
async fn updating_core_is_the_owners_dangerous_action() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let install = |allow_downgrade| InstallUpdate {
        allow_downgrade: Some(allow_downgrade),
        retry: None,
    };
    refused!(
        owner.call(install(false)).await,
        InstallUpdateError::FreshTicketNeeded
    );
    refused!(
        owner.call_with(install(true), core.ticketed()).await,
        InstallUpdateError::UpdateUnavailable
    );
    refused!(
        core.local().await.call(RollBack {}).await,
        RollBackError::UpdateUnavailable
    );
}

#[tokio::test]
async fn removing_the_core_from_its_account_ends_every_session() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    refused!(owner.call(Unpair {}).await, UnpairError::FreshTicketNeeded);

    let mut changes = core.state.access.changed.subscribe();
    owner.call_with(Unpair {}, core.ticketed()).await.unwrap();
    assert_eq!(changes.recv().await.unwrap(), access::Changed::Everyone);
    for (what, sql) in [
        (
            "owner",
            "SELECT COUNT(*) FROM core WHERE owner_user_id IS NOT NULL",
        ),
        ("sessions", "SELECT COUNT(*) FROM sessions"),
    ] {
        assert_eq!(core.count(sql).await, 0, "{what} left");
    }
    assert_eq!(
        core.count(
            "SELECT COUNT(*) FROM activity WHERE action = 'CoreRemoved'"
        )
        .await,
        1
    );
    refused!(
        owner.call(ListSessions {}).await,
        ListSessionsError::SessionEnded
    );
}

#[tokio::test]
async fn the_cli_leaves_the_account_before_it_unpairs() {
    rsfx::import!({
        BackendError, BackendRpcs, CoreRemoved, Unavailable, UnavailableReason
    } from "@amberite/contracts/backend");
    use backend_rpcs::LeaveAccount;
    use sharing::backend::fake::FakeBackend;
    rsfx::rpc::rpc_group!(struct Leave { LeaveAccount });

    // The backend is down for the first `LeaveAccount`, then has already removed the Core.
    let fake = FakeBackend::default();
    fake.fail::<LeaveAccount>(BackendError::Unavailable(Unavailable {
        reason: UnavailableReason::CoreOffline,
        message: "down".into(),
    }))
    .fail::<LeaveAccount>(BackendError::CoreRemoved(CoreRemoved {
        message: "removed".into(),
    }));
    let server = fake
        .server::<Leave>()
        .handle(fake.handler::<LeaveAccount>())
        .build()
        .unwrap();
    let url = fake.serve(server).await;

    let core = core_with_backend(Some(&url)).await;
    sqlx::query("UPDATE core SET backend_key = 'amc_key'")
        .execute(&core.state.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO users (id, name, updated_at) VALUES ('owner', 'Ilai', 0)",
    )
    .execute(&core.state.db)
    .await
    .unwrap();
    let cli = core.local().await;
    let status = cli.call(GetPairing {}).await.unwrap();
    assert_eq!(status.owner.as_deref(), Some("Ilai"));

    let left = cli.call(Unpair {}).await;
    assert!(
        matches!(&left, Err(RpcError::Defect(defect)) if defect.to_string().contains("could not reach Amberite")),
        "{left:?}"
    );
    assert!(
        cli.call(GetPairing {}).await.unwrap().paired,
        "nothing changed"
    );

    // Already gone from the backend: unpair here too.
    cli.call(Unpair {}).await.unwrap();
    let status = cli.call(GetPairing {}).await.unwrap();
    assert_eq!((status.paired, status.owner), (false, None));
}

#[tokio::test]
async fn slot_options_rotate_scheduled_backups_as_the_owners_dangerous_action()
{
    use crate::backups::records::Kind;

    let core = core().await;
    let server = core.server.clone();
    let owner = core.client(&core.sign_in("owner").await).await;
    let options =
        |automatic, manual, interval, delete_excess| SetBackupOptions {
            server_id: server.clone(),
            split_automatic: automatic,
            split_manual: manual,
            interval,
            delete_excess,
        };

    // Defaults: daily, 7 of the 15 slots for scheduled backups, due as soon as it can be.
    let listed = backups(&owner, &server).await;
    assert_eq!(
        (
            listed.options.split_automatic,
            listed.options.split_manual,
            listed.options.limit,
            listed.options.interval
        ),
        (7, 8, 15, 24)
    );
    assert!(listed.next_auto_backup_at.is_some());

    // Two scheduled backups, as the schedule makes them, each holding a slot.
    for _ in 0..2 {
        let (_, operation) = core
            .state
            .backups
            .create(&server, "Scheduled backup", Kind::Scheduled, None)
            .await
            .unwrap();
        core.state.backups.wait(operation).await.unwrap();
    }
    let listed = backups(&owner, &server).await;
    assert_eq!(listed.auto_count, 2);
    assert!(
        listed
            .backups
            .iter()
            .filter(|backup| backup.automated)
            .all(|backup| backup.rotates_at.is_some())
    );

    // A new interval and more slots for scheduled backups need no ticket.
    let changed = owner
        .call(options(Some(10), None, Some(12), false))
        .await
        .unwrap();
    assert!(changed.applied);
    refused!(
        owner.call(options(Some(16), None, None, false)).await,
        SetBackupOptionsError::InvalidBackupOptions
    );
    refused!(
        owner.call(options(Some(10), Some(4), None, false)).await,
        SetBackupOptionsError::InvalidBackupOptions
    );

    // Fewer scheduled slots than backups: named first, then deleted with a ticket.
    let named = owner
        .call(options(None, Some(14), None, false))
        .await
        .unwrap();
    assert!(!named.applied);
    assert_eq!(named.backup_ids.len(), 1);
    refused!(
        owner.call(options(None, Some(14), None, true)).await,
        SetBackupOptionsError::FreshTicketNeeded
    );
    assert_eq!(
        backups(&owner, &server).await.options.split_automatic,
        10,
        "unchanged until then"
    );
    let applied = owner
        .call_with(options(None, Some(14), None, true), core.ticketed())
        .await
        .unwrap();
    assert!(applied.applied);
    let listed = backups(&owner, &server).await;
    assert_eq!(listed.options.split_automatic, 1);
    assert_eq!(listed.backups.len(), 1);
    assert_ne!(listed.backups[0].id, named.backup_ids[0], "the oldest went");

    // Off: nothing is due, every slot is manual, and the last scheduled backup went too.
    owner
        .call_with(options(Some(0), None, None, true), core.ticketed())
        .await
        .unwrap();
    let listed = backups(&owner, &server).await;
    assert!(listed.next_auto_backup_at.is_none());
    assert!(listed.backups.is_empty());

    // A manual backup takes a manual slot, and is renamed.
    owner
        .call(options(Some(14), None, None, false))
        .await
        .unwrap();
    let create = |name: &str| CreateBackup {
        server_id: server.clone(),
        name: name.into(),
    };
    let one = owner.call(create("One")).await.unwrap().backup_id;
    refused!(
        owner.call(create("Two")).await,
        CreateBackupError::BackupSlotsFull
    );
    owner
        .call(RenameBackup {
            server_id: server.clone(),
            backup_id: one,
            name: "Renamed".into(),
        })
        .await
        .unwrap();
    assert_eq!(backups(&owner, &server).await.backups[0].name, "Renamed");
}

#[tokio::test]
async fn deleting_a_shared_server_owes_its_shares_deletion_and_forgets_its_history()
 {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let engine_db = core.state.db.clone();
    sqlx::query(
        "INSERT INTO instance_links (instance_id, link_kind, shared_instance_id, shared_instance_role) \
         VALUES (?, 'shared_instance', 'share-1', 'owner') ON CONFLICT (instance_id) DO UPDATE SET \
         link_kind = excluded.link_kind, shared_instance_id = excluded.shared_instance_id, \
         shared_instance_role = excluded.shared_instance_role",
    )
    .bind(&core.server)
    .execute(&engine_db)
    .await
    .unwrap();
    let entry = json!({
        "version": 1,
        "created": 0,
        "content": { "modrinthIds": [], "modpackId": null, "removedFiles": [], "gameVersion": "1.21.1", "loader": "vanilla", "loaderVersion": "" },
        "files": [],
        "diffs": [],
    });
    sqlx::query("INSERT INTO share_history (share_id, version, entry) VALUES ('share-1', 1, ?)")
        .bind(entry.to_string())
        .execute(&engine_db)
        .await
        .unwrap();

    // No backend answers: the deletion is owed, and sync sends it once one does.
    owner
        .call_with(
            DeleteServer {
                server_id: core.server.clone(),
            },
            core.ticketed(),
        )
        .await
        .unwrap();
    assert_eq!(
        core.count("SELECT COUNT(*) FROM backend_owed WHERE call LIKE '%\"delete_share\"%' AND call LIKE '%share-1%'").await,
        1
    );
    assert_eq!(
        core.count(
            "SELECT COUNT(*) FROM share_history WHERE share_id = 'share-1'"
        )
        .await,
        0
    );
}

#[tokio::test]
async fn a_server_with_nothing_installed_is_not_shared() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    refused!(
        owner
            .call(ShareServer {
                server_id: core.server.clone(),
                file_paths: Vec::new(),
                removed_paths: Vec::new(),
                restart: false,
            })
            .await,
        ShareServerError::NothingInstalled
    );
    assert!(
        engine::instance::get(&core.state.engine, &core.server)
            .await
            .unwrap()
            .unwrap()
            .shared_instance
            .is_none()
    );
}

#[tokio::test]
async fn storage_answers_without_the_store_and_the_store_is_forwarded_to() {
    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    // The store is not running here, and the status answers anyway, without waiting for it.
    let storage = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        owner.call(GetStorage {}),
    )
    .await
    .expect("GetStorage waited for a store that is not running")
    .unwrap();
    assert!(storage.enabled);
    assert_eq!(storage.egress_cap, 50u64 << 30);
    assert!(storage.cap >= 10 << 30);

    // Anyone may reach the store, which checks its own tickets, but only while it runs.
    let response = core
        .file("GET", "/store/versions/x", None, None, Body::empty())
        .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn the_owner_sets_the_servers_name_channel_and_launch_settings_on_its_instance()
 {
    let core = core().await;
    let server = core.server.clone();
    let owner = core.client(&core.sign_in("owner").await).await;
    let edit = |name: Option<&str>, update_channel| EditServer {
        server_id: server.clone(),
        name: name.map(Into::into),
        update_channel,
    };

    assert_eq!(
        servers(&owner).await[0].update_channel,
        ReleaseChannel::Release
    );
    owner
        .call(edit(None, Some(ReleaseChannel::Beta)))
        .await
        .unwrap();
    assert_eq!(
        servers(&owner).await[0].update_channel,
        ReleaseChannel::Beta
    );

    refused!(
        owner.call(edit(Some("  "), None)).await,
        EditServerError::InvalidName
    );
    owner.call(edit(Some(" Survival "), None)).await.unwrap();
    let after = &servers(&owner).await[0];
    assert_eq!(after.name, "Survival");
    assert_eq!(
        after.update_channel,
        ReleaseChannel::Beta,
        "a rename keeps the channel"
    );

    owner
        .call(SetMemory {
            server_id: server.clone(),
            memory_mb: 3072,
        })
        .await
        .unwrap();
    let performance = owner
        .call(SetFlags {
            server_id: server.clone(),
            flags: Some(vec!["-XX:+UseZGC".into()]),
        })
        .await
        .unwrap();
    assert_eq!(performance.memory_mb, 3072);
    assert!(performance.custom_flags);
    let java = core._dir.path().join("java");
    std::fs::write(&java, "").unwrap();
    let java = java.to_str().unwrap().to_owned();
    owner
        .call(SetJava {
            server_id: server.clone(),
            path: Some(java.clone()),
        })
        .await
        .unwrap();
    let instance = engine::instance::get(&core.state.engine, &server)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(instance.instance.name, "Survival");
    let instances::InstanceKind::Server(config) = instance.instance.kind else {
        panic!("a server's instance is a server");
    };
    assert_eq!(config.memory_mb, 3072);
    assert_eq!(config.java_args.unwrap(), ["-XX:+UseZGC"]);
    assert_eq!(config.java_path, Some(java));
}

#[tokio::test]
async fn a_server_exports_as_a_pack() {
    use std::io::Read;

    use engine::pack::install_from::{PackDependency, PackFormat};

    let core = core().await;
    let server = core.server.clone();
    let token = core.sign_in("owner").await;
    crate::servers::platform::set(
        &core.state.engine,
        &server,
        &crate::servers::platform::Platform {
            loader: instances::ModLoader::Fabric,
            game_version: "1.21.1".into(),
            loader_version: Some("0.16.0".into()),
        },
    )
    .await
    .unwrap();
    let config = core.state.servers.paths().server(&server).join("config");
    std::fs::create_dir_all(config.join("sub")).unwrap();
    std::fs::write(config.join("sub/a.toml"), "a = 1").unwrap();

    let response = core
        .file(
            "GET",
            &format!("/files/servers/{server}/modpack"),
            Some(&token),
            None,
            Body::empty(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-disposition"],
        "attachment; filename=\"A.mrpack\""
    );
    let bytes = body(response).await;
    let mut pack = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let index: PackFormat =
        serde_json::from_reader(pack.by_name("modrinth.index.json").unwrap())
            .unwrap();
    assert_eq!(index.name, "A");
    assert_eq!(index.dependencies[&PackDependency::Minecraft], "1.21.1");
    assert_eq!(index.dependencies[&PackDependency::FabricLoader], "0.16.0");
    let mut text = String::new();
    pack.by_name("overrides/config/sub/a.toml")
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    assert_eq!(text, "a = 1");
}

#[tokio::test]
async fn engine_wide_access_is_the_owners() {
    let core = core().await;
    let engine_access: Arc<dyn engine::access::Access> =
        core.state.access.clone();
    let session = |user: &str, owner| access::Caller::Session {
        id: user.into(),
        user_id: user.into(),
        owner,
    };
    for (caller, allowed) in [
        (access::Caller::Local, true),
        (session("owner", true), true),
        (session("stranger", false), false),
    ] {
        let granted = engine_access.require(&caller, None).await.is_ok();
        assert_eq!(granted, allowed, "{caller:?}");
    }
}

#[tokio::test]
async fn the_content_is_announced_once_an_install_lets_the_server_go() {
    let core = core().await;
    let mut server =
        Box::pin(core.state.engine.pool().reactive(
            [instances::changes::keys::instance(&core.server)],
            || std::future::ready(Ok::<_, rsfx::Never>(())),
        ));
    futures::StreamExt::next(&mut server).await;
    let hold = core.state.servers.hold(&core.server).unwrap();
    super::servers::finish_job(Arc::clone(&core.state), hold).await;

    futures::StreamExt::next(&mut server).await;
    assert_eq!(core.state.servers.phase(&core.server), None);
}

/// A backend whose Core's owner reads share `share` alone: its latest version is `version`, read
/// with the Core's key through the Core's own RPC.
async fn share_versions(version: Arc<std::sync::atomic::AtomicI32>) -> String {
    rsfx::import!({ BackendRpcs } from "@amberite/contracts/backend");
    use backend_rpcs::GetLatestShareVersion;
    rsfx::rpc::rpc_group!(struct LatestShareVersion { GetLatestShareVersion });

    let manifest = json!({
        "content": {
            "modrinthIds": [],
            "modpackId": null,
            "removedFiles": [],
            "gameVersion": "1.21.1",
            "loader": "fabric",
            "loaderVersion": "0.16.0",
        },
        "versionHash": hex::encode(<sha2::Sha256 as sha2::Digest>::digest(b"")),
        "externalFiles": [],
    })
    .to_string();
    let fake = sharing::backend::fake::FakeBackend::default();
    let answering = fake.clone();
    let latest = move |request: GetLatestShareVersion,
                       context: rsfx::rpc::RpcContext| {
        let refused = |tag: &str| {
            serde_json::from_value(json!({
                "_tag": tag,
                "reason": "notOwner",
                "resource": "share",
                "message": "no",
            }))
            .unwrap()
        };
        std::future::ready(
            if context.headers().get("authorization") != Some("Bearer amc_key")
            {
                Err(rsfx::rpc::Failure::Fail(refused("InvalidCredentials")))
            } else if request.id == "deleted" {
                Err(rsfx::rpc::Failure::Fail(refused("NotFound")))
            } else if request.id != "share" {
                Err(rsfx::rpc::Failure::Fail(refused("Forbidden")))
            } else {
                let version = version.load(std::sync::atomic::Ordering::SeqCst);
                answering.attach::<GetLatestShareVersion>(
                    manifest.clone().into_bytes(),
                );
                Ok(serde_json::from_value(
                    json!({ "version": version, "ready": true }),
                )
                .unwrap())
            },
        )
    };
    let server = rsfx::rpc::RpcServer::builder::<LatestShareVersion>()
        .handle(latest)
        .build()
        .unwrap();
    fake.serve(server).await
}

/// The App's call.
fn follow_instance(core: &Core, share: &str) -> FollowInstance {
    FollowInstance {
        server_id: core.server.clone(),
        instance_id: "app-instance".into(),
        instance_name: "Our pack".into(),
        shared_instance_id: share.into(),
        restart: false,
    }
}

#[tokio::test]
async fn a_stopped_server_follows_an_instance_at_once() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;

    assert!(
        owner.call(follow_instance(&core, "another")).await.is_err(),
        "only a share the owner reads"
    );
    owner.call(follow_instance(&core, "share")).await.unwrap();
    assert!(
        engine::install::installing(&core.state.engine, &core.server),
        "the version installs now"
    );
    let linked = servers(&owner).await[0].linked_instance.clone().unwrap();
    assert_eq!(linked.id, "app-instance");
    assert_eq!(linked.shared_instance_id.as_deref(), Some("share"));
    assert_ne!(linked.state, LinkedPackState::Pending);
}

#[tokio::test]
async fn a_running_server_takes_the_newest_pushed_version_once_it_stops() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core =
        core_with_backend(Some(&share_versions(Arc::clone(&version)).await))
            .await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let pending = || core.count("SELECT pending FROM follows");
    tokio::spawn(super::follow::apply_on_stop(Arc::clone(&core.state)));

    core.state.servers.pretend_running(&core.server);
    owner.call(follow_instance(&core, "share")).await.unwrap();
    assert_eq!(pending().await, 1);
    let linked = servers(&owner).await[0].linked_instance.clone().unwrap();
    assert_eq!(linked.state, LinkedPackState::Pending);
    assert_eq!(linked.version, None);

    // A newer push still waits, and the update reads the newest version once it runs.
    version.store(3, std::sync::atomic::Ordering::SeqCst);
    owner.call(follow_instance(&core, "share")).await.unwrap();
    assert_eq!(pending().await, 1);

    let mut watch = owner.stream(WatchServers {});
    watch.next().await.unwrap().unwrap();
    core.state.servers.pretend_ended(&core.server);
    // The version leaves the queue before the server's list says it changed.
    while pending().await != 0 {
        watch.next().await.unwrap().unwrap();
    }
    assert_eq!(
        core.count("SELECT COUNT(*) FROM follows WHERE state = 'pending'")
            .await,
        0
    );
}

/// Waits until server `A` shows its instance's version as `state`, or applied with none.
async fn linked_until(client: &Client, state: Option<LinkedPackState>) {
    let mut watch = client.stream(WatchServers {});
    loop {
        let servers = watch.next().await.unwrap().unwrap();
        let linked = servers[0].linked_instance.as_ref();
        if linked.map(|linked| &linked.state) == state.as_ref() {
            return;
        }
    }
}

#[tokio::test]
async fn a_version_that_failed_is_refused_a_second_and_applies_on_a_retry() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;
    stub::installs(&core.server, [Install::Fail, Install::Succeed]);
    owner.call(follow_instance(&core, "share")).await.unwrap();
    linked_until(&owner, Some(LinkedPackState::Failed)).await;

    refused!(
        owner.call(follow_instance(&core, "share")).await,
        FollowInstanceError::ServerBusy
    );
    assert_eq!(stub::left(&core.server), 1);

    retry_update(&core).await;
    linked_until(&owner, None).await;
    assert_eq!(stub::left(&core.server), 0);
}

#[tokio::test]
async fn a_push_while_the_server_stops_for_another_starts_it_again() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;
    core.state.servers.pretend_running(&core.server);
    core.state.servers.pretend_stopping(&core.server);
    for _ in 0..2 {
        owner
            .call(FollowInstance {
                restart: true,
                ..follow_instance(&core, "share")
            })
            .await
            .unwrap();
        let starts = core.count("SELECT start_after FROM follows").await;
        assert_eq!(starts, 1);
    }
    let stopped = core.state.servers.stop(&core.server).await;
    assert!(stopped.is_err(), "no Java runs");
    let starts = core.count("SELECT start_after FROM follows").await;
    assert_eq!(starts, 0);
}

rsfx::import!({ EngineRpcs } from "@amberite/contracts/engine");
use engine_rpcs::{
    ApplyShareResume, BulkUpdateContentDiscard, BulkUpdateContentDiscardError,
    InstallExistingInstanceResume, RepairContent, RepairContentError,
    WatchInstances, WatchWorkflows,
};

/// The owner's client of the server's engine, and the install it works on.
async fn engine_run(core: &Core) -> (RpcClient<EngineRpcs>, String) {
    let token = core.sign_in("owner").await;
    let client = rpc_socket::<EngineRpcs>(&core.router, Some(&token))
        .await
        .unwrap();
    let runs = client.stream(WatchWorkflows {}).next().await.unwrap();
    let execution_id = runs.unwrap().remove(0).execution_id;
    (client, execution_id)
}

/// Retries the server's failed update, as the App's download manager does.
async fn retry_update(core: &Core) {
    let (client, execution_id) = engine_run(core).await;
    client
        .call(ApplyShareResume { execution_id })
        .await
        .unwrap();
}

fn bulk_update(server: &str) -> BulkUpdateContent {
    BulkUpdateContent {
        run_id: crate::util::new_id(),
        instance_id: server.to_owned(),
        updates: Vec::new(),
    }
}

/// The App turns its buttons off, but a second App or another device may not know yet.
#[tokio::test]
async fn the_engines_calls_do_not_change_a_server_that_runs() {
    let core = core().await;
    let token = core.sign_in("owner").await;
    let client = rpc_socket::<EngineRpcs>(&core.router, Some(&token))
        .await
        .unwrap();
    core.state.servers.pretend_running(&core.server);

    let update = BulkUpdateContentDiscard(bulk_update(&core.server));
    refused!(
        client.call(update).await,
        BulkUpdateContentDiscardError::InstanceRunning
    );
    let repair = RepairContent {
        instance_id: core.server.clone(),
    };
    refused!(
        client.call(repair).await,
        RepairContentError::InstanceRunning
    );
    assert!(!core.state.servers.engine_installing(&core.server));
}

/// As after a rollback of Core, whose older database has an install that the server is long past.
#[tokio::test]
async fn an_install_left_from_before_waits_for_a_server_that_runs() {
    let core = core().await;
    let token = core.sign_in("owner").await;
    let client = rpc_socket::<EngineRpcs>(&core.router, Some(&token))
        .await
        .unwrap();
    let servers = &core.state.servers;
    let engine = &core.state.engine;
    let other = servers.create("B").await.unwrap().id;
    let mut left = Vec::new();
    for id in [&core.server, &other] {
        stub::installs(id, [Install::Fail, Install::Succeed]);
        let execution_id =
            engine::install::install_existing_instance(engine, id, false)
                .await
                .unwrap();
        let failed = engine::install::settled(engine, &execution_id).await;
        assert!(failed.is_err());
        left.push(execution_id);
    }
    servers.pretend_running(&core.server);
    for execution_id in &left {
        let execution_id = execution_id.clone();
        client
            .call(InstallExistingInstanceResume { execution_id })
            .await
            .unwrap();
    }
    let done = async |execution_id: &str| {
        engine::install::resumed(engine, execution_id).await;
        engine::install::settled(engine, execution_id)
            .await
            .unwrap();
    };
    // By then the first would be done too.
    done(&left[1]).await;
    assert_eq!(stub::left(&core.server), 1);
    let repair = RepairContent {
        instance_id: core.server.clone(),
    };
    refused!(
        client.call(repair).await,
        RepairContentError::InstanceRunning
    );

    servers.pretend_ended(&core.server);
    done(&left[0]).await;
    assert_eq!(stub::left(&core.server), 0);
}

#[tokio::test]
async fn a_version_that_cannot_be_read_waits_for_the_next_stop() {
    let core = core_with_backend(None).await;
    left_applying(&core).await;
    sqlx::query("UPDATE follows SET state = 'pending', pending = 1")
        .execute(&core.state.db)
        .await
        .unwrap();
    let state = Arc::clone(&core.state);
    super::follow::apply_pending(state, core.server.clone()).await;
    assert_eq!(core.count("SELECT pending FROM follows").await, 1);
    assert!(core.state.servers.hold(&core.server).is_ok());
}

/// Nobody can read it any more, so it would wait forever and never say why.
#[tokio::test]
async fn a_version_whose_share_is_gone_stops_waiting() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    left_applying(&core).await;
    sqlx::query(
        "UPDATE follows SET state = 'pending', pending = 1, \
         shared_instance_id = 'deleted'",
    )
    .execute(&core.state.db)
    .await
    .unwrap();
    let state = Arc::clone(&core.state);
    super::follow::apply_pending(state, core.server.clone()).await;
    let failed =
        "SELECT COUNT(*) FROM follows WHERE state = 'failed' AND NOT pending";
    assert_eq!(core.count(failed).await, 1);
    assert!(core.state.servers.hold(&core.server).is_ok());
}

/// Marks a version as applying to the server, as a Core that stopped mid-update left it.
async fn left_applying(core: &Core) {
    sqlx::query(
        "INSERT INTO follows (server_id, instance_id, instance_name, shared_instance_id, state) \
         VALUES (?, 'app-instance', 'Our pack', 'share', 'applying')",
    )
    .bind(&core.server)
    .execute(&core.state.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_version_left_applying_with_no_install_applies_again() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;
    stub::installs(&core.server, [Install::Succeed]);
    left_applying(&core).await;

    tokio::spawn(super::follow::apply_on_stop(Arc::clone(&core.state)));
    linked_until(&owner, None).await;
    assert_eq!(stub::left(&core.server), 0);
}

#[tokio::test]
async fn an_install_core_took_up_again_still_reports_how_it_ended() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;
    stub::installs(&core.server, [Install::Fail, Install::Succeed]);
    let engine = &core.state.engine;
    engine::install::apply_followed_share(engine, &core.server, "share")
        .await
        .unwrap();
    left_applying(&core).await;

    tokio::spawn(super::follow::apply_on_stop(Arc::clone(&core.state)));
    linked_until(&owner, Some(LinkedPackState::Failed)).await;
    retry_update(&core).await;
    linked_until(&owner, None).await;
}

/// A run left waiting would refuse the server's start and its next install.
#[tokio::test]
async fn a_failed_loader_install_leaves_the_server_as_it_was() {
    use crate::servers::platform::{self, Platform};

    let core = core().await;
    let engine = &core.state.engine;
    let fabric = |game_version: &str| Platform {
        loader: instances::ModLoader::Fabric,
        game_version: game_version.into(),
        loader_version: Some("0.16.0".into()),
    };
    let before = fabric("1.21.1");
    platform::set(engine, &core.server, &before).await.unwrap();
    stub::installs(&core.server, [Install::Fail]);

    let failed =
        platform::install(&core.state.servers, &core.server, &fabric("1.21.4"))
            .await;
    assert!(failed.is_err());
    assert!(!core.state.servers.engine_installing(&core.server));
    let now = platform::platform(engine, &core.server).await.unwrap();
    assert_eq!(now, Some(before));
}

/// It would open its world with a version whose install was cancelled, or not start at all.
#[tokio::test]
async fn a_version_change_core_stopped_during_is_undone_once_cancelled() {
    use crate::servers::platform::{self, Platform};

    let core = core().await;
    let engine = &core.state.engine;
    let vanilla = |game_version: &str| Platform {
        loader: instances::ModLoader::Vanilla,
        game_version: game_version.into(),
        loader_version: None,
    };
    platform::set(engine, &core.server, &vanilla("1.21.1"))
        .await
        .unwrap();
    stub::installs(&core.server, [Install::Hang]);
    let install = tokio::spawn({
        let (servers, id) =
            (Arc::clone(&core.state.servers), core.server.clone());
        async move { platform::install(&servers, &id, &vanilla("1.21.4")).await }
    });
    let token = core.sign_in("owner").await;
    let client = rpc_socket::<EngineRpcs>(&core.router, Some(&token))
        .await
        .unwrap();
    let mut instances = client.stream(WatchInstances {});
    let installing = |list: &[Instance]| {
        list.iter().any(|instance| {
            instance.install_stage == InstanceInstallStage::MinecraftInstalling
        })
    };
    while !installing(&instances.next().await.unwrap().unwrap()) {}
    // The engine takes the install up again after a restart; what waited for it is gone.
    install.abort();
    let _ = install.await;
    let taken_up =
        tokio::spawn(platform::take_up(Arc::clone(&core.state.servers)));
    let (_, execution_id) = engine_run(&core).await;
    // The cancel would put its files over the restored ones.
    let restore = core
        .state
        .backups
        .restore(&core.server, "backup", None)
        .await;
    assert!(matches!(
        restore,
        Err(crate::backups::Error::Server(ServerError::Installing))
    ));
    engine::install::cancel(engine, &execution_id).await;
    taken_up.await.unwrap();

    let instance = engine::instance::get(engine, &core.server).await.unwrap();
    assert_eq!(
        instance.unwrap().instance.install_stage,
        instances::InstanceInstallStage::Installed
    );
    let now = platform::platform(engine, &core.server).await.unwrap();
    assert_eq!(now, Some(vanilla("1.21.1")));
}

#[tokio::test]
async fn a_server_that_stops_with_no_version_waiting_is_not_held() {
    let core = core().await;
    // A hold shows as an install.
    let changes = core.state.servers.changes();
    super::follow::apply_pending(Arc::clone(&core.state), core.server.clone())
        .await;
    assert!(!changes.has_changed().unwrap());
}

#[tokio::test]
async fn a_waiting_version_is_not_an_owner_action() {
    let version = Arc::new(std::sync::atomic::AtomicI32::new(2));
    let core = core_with_backend(Some(&share_versions(version).await)).await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let servers = &core.state.servers;
    servers.pretend_running(&core.server);
    owner.call(follow_instance(&core, "share")).await.unwrap();
    servers.pretend_ended(&core.server);
    let generation = servers.generation(&core.server);

    super::follow::apply_pending(Arc::clone(&core.state), core.server.clone())
        .await;
    assert_eq!(core.count("SELECT pending FROM follows").await, 0);
    assert_eq!(
        servers.generation(&core.server),
        generation,
        "it would cancel a crash restart"
    );
}

#[tokio::test]
async fn turning_crash_restart_off_cancels_one_that_waits() {
    rsfx::import!({ Restarts } from "@amberite/contracts/core");

    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let servers = &core.state.servers;
    let set = |crash| SetRestarts {
        server_id: core.server.clone(),
        restarts: Restarts {
            crash,
            schedule: None,
            smart_after_hours: None,
        },
    };
    let generation = servers.generation(&core.server);
    owner.call(set(true)).await.unwrap();
    assert_eq!(servers.generation(&core.server), generation);
    // A restart that waits is dropped once this moves.
    owner.call(set(false)).await.unwrap();
    assert_ne!(servers.generation(&core.server), generation);
}

#[tokio::test]
async fn the_doctor_and_disk_usage_are_the_owners() {
    rsfx::import!({ CheckState } from "@amberite/contracts/core");

    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;

    let doctor = owner.call(GetDoctor {}).await.unwrap();
    let names: Vec<&str> = doctor
        .checks
        .iter()
        .map(|check| check.name.as_str())
        .collect();
    assert_eq!(
        names,
        ["pairing", "backend", "router", "ports", "java", "sandbox"]
    );
    // No backend is set and the network is off in tests. Whether a sandbox works depends on the
    // computer.
    for check in &doctor.checks[..5] {
        let expected = if check.name == "java" {
            CheckState::Ok
        } else {
            CheckState::Skip
        };
        assert_eq!(check.state, expected, "{}", check.name);
    }
    assert!(!doctor.installed);
    let disk = owner.call(GetDiskUsage {}).await.unwrap();
    assert_eq!(disk.servers[0].name, "A");

    let stranger = core.stranger().await;
    refused!(stranger.call(GetDoctor {}).await, GetDoctorError::Forbidden);
    refused!(
        stranger.call(GetDiskUsage {}).await,
        GetDiskUsageError::Forbidden
    );
}

/// A socket of RPCs on `router` as the session `token`, as the App opens over Connect.
async fn rpc_socket<G: rsfx::rpc::RpcGroup>(
    router: &Router,
    token: Option<&str>,
) -> Result<RpcClient<G>, StatusCode> {
    use axum::http::header::{AUTHORIZATION, CONNECTION, UPGRADE};
    use hyper_util::rt::TokioIo;

    let (app, ours) = tokio::io::duplex(1 << 16);
    tokio::spawn(super::serve_connection(ours, router.clone()));
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(app))
            .await
            .unwrap();
    tokio::spawn(connection.with_upgrades());
    let mut request = Request::get("/rpc")
        .header(UPGRADE, shared::RPC_PROTOCOL)
        .header(CONNECTION, "upgrade");
    if let Some(token) = token.filter(|token| !token.is_empty()) {
        request = request.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    let request = request
        .body(http_body_util::Empty::<bytes::Bytes>::new())
        .unwrap();
    let mut response = sender.send_request(request).await.unwrap();
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        return Err(response.status());
    }
    let upgraded = hyper::upgrade::on(&mut response).await.unwrap();
    Ok(RpcClient::socket(
        rsfx::socket::Socket::from_stream(TokioIo::new(upgraded)),
        rsfx::rpc::RpcSerialization::Ndjson,
    ))
}

/// The engine's RPCs reach a Core at `/rpc` on its router: as POSTs, where the local socket's caller
/// is its own user, and as a socket a session upgrades to, as the App opens over Connect.
#[tokio::test]
async fn engine_rpcs_answer_the_cli_and_a_session_socket() {
    use rsfx::rpc::{RpcClient, RpcError, RpcSerialization};

    rsfx::import!({ EngineRpcs } from "@amberite/contracts/engine");

    use engine_rpcs::{
        GetInstances, GetInstancesError, ListInstanceLogs,
        ListInstanceLogsError,
    };

    let core = core().await;
    // Reaches this machine, so it is not marked `Remote`.
    let get = || GetInstances {
        ids: vec![core.server.clone()],
    };
    // A server's logs, which the contract marks `Remote`.
    let logs = || ListInstanceLogs {
        instance_id: core.server.clone(),
        without_output: Some(true),
    };

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/rpc", listener.local_addr().unwrap());
    let cli = core.router.clone().layer(axum::Extension(Local));
    tokio::spawn(axum::serve(listener, cli).into_future());
    let cli =
        RpcClient::<EngineRpcs>::http(&url, RpcSerialization::Ndjson).unwrap();
    assert_eq!(cli.call(get()).await.unwrap()[0].id, core.server);

    let socket = async |token: &str| {
        rpc_socket::<EngineRpcs>(&core.router, Some(token)).await
    };
    let owner = socket(&core.sign_in("owner").await).await.unwrap();
    owner.call(logs()).await.unwrap();
    let machine = owner.call(get()).await;
    assert!(
        matches!(
            machine,
            Err(RpcError::Failure(GetInstancesError::Forbidden(_)))
        ),
        "{machine:?}"
    );
    // A socket that brings a session the Core does not know is refused, so the App signs in again.
    assert_eq!(
        socket("not-a-session").await.err(),
        Some(StatusCode::UNAUTHORIZED)
    );

    // A session that ends while its socket is open: the next call says so, not that it is
    // forbidden, so the App knows to sign in again.
    sqlx::query("UPDATE sessions SET expires_at = 0")
        .execute(&core.state.db)
        .await
        .unwrap();
    let ended = owner.call(logs()).await;
    assert!(
        matches!(
            ended,
            Err(RpcError::Failure(ListInstanceLogsError::SessionEnded(_)))
        ),
        "{ended:?}"
    );
}

/// The settings answer the owner over the connection, and a watch sends each write. Choosing
/// what Core installs next needs a fresh ticket; a stranger and an ended session are refused.
#[tokio::test]
async fn server_settings_answer_the_owner_and_follow_each_write() {
    rsfx::import!({ UpdateChannel } from "@amberite/contracts/settings");

    let core = core().await;
    let owner = core.client(&core.sign_in("owner").await).await;
    let mut watch = owner.stream(WatchServerSettings {});
    let mut settings = watch.next().await.unwrap().unwrap();
    assert_eq!(owner.call(GetServerSettings {}).await.unwrap(), settings);

    settings.storage_enabled = false;
    settings.storage_cap = Some(1 << 30);
    owner
        .call(SetServerSettings {
            settings: settings.clone(),
        })
        .await
        .unwrap();
    assert_eq!(watch.next().await.unwrap().unwrap(), settings);

    settings.update_channel = UpdateChannel::Beta;
    let unticketed = owner
        .call(SetServerSettings {
            settings: settings.clone(),
        })
        .await;
    assert!(
        matches!(
            unticketed,
            Err(RpcError::Failure(
                SetServerSettingsError::FreshTicketNeeded(_)
            ))
        ),
        "{unticketed:?}"
    );
    owner
        .call_with(
            SetServerSettings {
                settings: settings.clone(),
            },
            CallOptions::default()
                .header(shared::TICKET_HEADER, core.ticket("owner")),
        )
        .await
        .unwrap();
    assert_eq!(watch.next().await.unwrap().unwrap(), settings);

    let stranger = core.stranger().await;
    let refused = stranger.call(GetServerSettings {}).await;
    assert!(
        matches!(
            refused,
            Err(RpcError::Failure(GetServerSettingsError::Forbidden(_)))
        ),
        "{refused:?}"
    );

    sqlx::query("UPDATE sessions SET expires_at = 0")
        .execute(&core.state.db)
        .await
        .unwrap();
    let ended = owner.call(GetServerSettings {}).await;
    assert!(
        matches!(
            ended,
            Err(RpcError::Failure(GetServerSettingsError::SessionEnded(_)))
        ),
        "{ended:?}"
    );
}
