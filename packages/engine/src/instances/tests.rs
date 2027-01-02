//! What needs a whole engine: making, editing and deleting instances.

use crate::Engine;
use crate::access::BoxFuture;
use crate::state::tests::{
    add_instance, add_server, config, engine, link_dir, write,
};
use crate::state::{EngineConfig, InstanceHooks};
use ::instances::{
    ClientConfig, CreateInstance, EditInstance, InstanceError,
    InstanceInstallStage, InstanceKind, InstanceLink, InstanceMetadata,
    Lookups, ModLoader, ServerConfigPatch, adapters::sqlite::instance_rows,
};
use std::sync::Arc;
use tokio::sync::Notify;
use uuid::Uuid;

fn input(id: &str, folder: &str) -> CreateInstance {
    CreateInstance {
        kind: InstanceKind::Client(ClientConfig {}),
        id: Some(id.to_string()),
        name: "Server".to_string(),
        path: Some(folder.to_string()),
        game_version: "1.21.1".to_string(),
        loader: ModLoader::Vanilla,
        icon_config: None,
        link: InstanceLink::Unmanaged,
        install_stage: InstanceInstallStage::NotInstalled,
    }
}

async fn create(
    engine: &Engine,
    input: CreateInstance,
) -> crate::Result<InstanceMetadata> {
    let nothing = Lookups {
        loader_version: None,
        icon_path: None,
    };
    engine.instances.create(input, async { Ok(nothing) }).await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_chooses_the_id_and_folder() {
    crate::install_crypto_provider();
    let tmp = tempfile::tempdir().unwrap();
    let servers = tmp.path().join("servers");
    let state = Engine::new(EngineConfig {
        instances_dir: servers.clone(),
        ..config(tmp.path().join("engine")).await
    })
    .await
    .unwrap();
    let id = Uuid::new_v4().to_string();

    let instance = create(&state, input(&id, &id)).await.unwrap().instance;
    assert_eq!((instance.id.as_str(), instance.path.as_str()), (&*id, &*id));
    assert!(servers.join(&id).is_dir());

    let other = Uuid::new_v4().to_string();
    assert!(create(&state, input(&id, &other)).await.is_err());
    assert!(create(&state, input(&other, &id)).await.is_err());
    assert!(create(&state, input(&other, "../escape")).await.is_err());
    assert!(!servers.join(&other).exists());
    assert!(!tmp.path().join("escape").exists());
}

#[tokio::test]
async fn two_edits_at_once_both_stay() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    add_server(&engine, "server", "server", 25565).await;
    let flags = vec!["-XX:+UseZGC".to_owned()];
    let memory = EditInstance {
        name: Some("Renamed".to_owned()),
        server: Some(ServerConfigPatch {
            memory_mb: Some(3072),
            ..Default::default()
        }),
        ..Default::default()
    };
    let java = EditInstance {
        server: Some(ServerConfigPatch {
            java_args: Some(Some(flags.clone())),
            ..Default::default()
        }),
        ..Default::default()
    };

    let (first, second) = tokio::join!(
        engine.instances.edit("server", memory),
        engine.instances.edit("server", java),
    );
    first.unwrap();
    second.unwrap();

    let server = instance_rows::get_instance_by_id("server", &engine.pool)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(server.name, "Renamed");
    let InstanceKind::Server(config) = server.kind else {
        panic!("a server stays a server");
    };
    assert_eq!(config.memory_mb, 3072);
    assert_eq!(config.java_args, Some(flags));
}

/// Says when a removal enters `removing`, and holds it there until released.
#[derive(Default)]
struct Gate {
    entered: Notify,
    released: Notify,
}

impl InstanceHooks for Gate {
    fn removing<'a>(&'a self) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async {
            self.entered.notify_one();
            self.released.notified().await;
            Box::new(()) as Box<dyn Send>
        })
    }
}

#[tokio::test]
async fn the_folders_stay_until_the_removing_hook_lets_go() {
    let dir = tempfile::tempdir().unwrap();
    let gate = Arc::new(Gate::default());
    let engine = Engine::new(EngineConfig {
        hooks: Some(gate.clone()),
        ..config(dir.path().to_path_buf()).await
    })
    .await
    .unwrap();
    add_instance(&engine, "local:a", "A").await;
    let folder = engine.directories.instances_dir().join("A");
    std::fs::create_dir_all(&folder).unwrap();
    let private = engine.directories.instance_private_dir("local:a");
    std::fs::create_dir_all(&private).unwrap();
    let run = engine.directories.run_folder("local:a");
    std::fs::create_dir_all(&run).unwrap();
    // The sandbox links folders of the person into a game's home, such as Documents.
    let outside = tempfile::tempdir().unwrap();
    let document = outside.path().join("file.txt");
    std::fs::write(&document, "mine").unwrap();
    link_dir(outside.path(), &private.join("Documents"));

    let removal = tokio::spawn({
        let engine = Arc::clone(&engine);
        async move { engine.instances.remove("local:a").await }
    });
    gate.entered.notified().await;
    assert!(folder.exists());
    gate.released.notify_one();
    removal.await.unwrap().unwrap();
    assert!(!folder.exists());
    assert!(!private.exists());
    assert!(!run.exists());
    assert_eq!(std::fs::read_to_string(document).unwrap(), "mine");
}

#[tokio::test]
async fn a_delete_that_waited_leaves_a_new_instance_in_the_same_folder() {
    let dir = tempfile::tempdir().unwrap();
    let gate = Arc::new(Gate::default());
    let engine = Engine::new(EngineConfig {
        hooks: Some(gate.clone()),
        ..config(dir.path().to_path_buf()).await
    })
    .await
    .unwrap();
    add_instance(&engine, "old", "Survival").await;
    let second = tokio::spawn({
        let engine = Arc::clone(&engine);
        async move { engine.instances.remove("old").await }
    });
    gate.entered.notified().await;

    // What the first delete does, before the person makes the new one.
    instance_rows::delete_instance_by_id("old", &engine.pool)
        .await
        .unwrap();
    add_instance(&engine, "new", "Survival").await;
    let instances = engine.directories.instances_dir();
    let world = instances.join("Survival/saves/World/level.dat");
    write(&world);

    gate.released.notify_one();
    second.await.unwrap().unwrap();
    assert!(world.exists());
}

#[tokio::test]
async fn an_instance_is_listed_until_all_its_files_are_gone() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    add_server(&engine, "server", "Server", 25565).await;
    add_instance(&engine, "player", "Player").await;
    add_instance(&engine, "other", "Other").await;
    let instances = engine.directories.instances_dir();
    let others = instances.join("Other/saves/World/level.dat");
    write(&others);
    let listed = async |id| {
        instance_rows::get_instance_by_id(id, &engine.pool)
            .await
            .unwrap()
            .is_some()
    };

    for (id, folder) in [("server", "Server"), ("player", "Player")] {
        let world = instances.join(folder).join("saves/World/level.dat");
        write(&world);
        // A file in a folder's place cannot be removed as one.
        let run = engine.directories.run_folder(id);
        write(&run);

        let left = engine.instances.remove(id).await.unwrap_err();
        assert!(matches!(left, InstanceError::FilesLeft(_)), "{left}");
        assert!(listed(id).await);
        assert!(run.exists());

        std::fs::remove_file(&run).unwrap();
        engine.instances.remove(id).await.unwrap();
        assert!(!listed(id).await);
        assert!(!world.exists());
    }
    assert!(listed("other").await);
    assert!(others.exists());
}

/// Another program has a file of the world open.
#[cfg(windows)]
#[tokio::test]
async fn a_file_that_is_open_elsewhere_can_be_deleted_later() {
    use std::os::windows::fs::OpenOptionsExt;

    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path().to_path_buf()).await;
    add_instance(&engine, "player", "Player").await;
    let folder = engine.directories.instances_dir().join("Player");
    let world = folder.join("saves/World/level.dat");
    write(&world);
    let open = std::fs::File::options()
        .read(true)
        .share_mode(0)
        .open(&world)
        .unwrap();

    let left = engine.instances.remove("player").await.unwrap_err();
    assert!(matches!(left, InstanceError::FilesLeft(_)), "{left}");
    assert!(world.exists());

    drop(open);
    engine.instances.remove("player").await.unwrap();
    assert!(!folder.exists());
}
