#![allow(
    clippy::disallowed_methods,
    reason = "no crash cuts off a test's files"
)]
use copal_files::Folder;
use copal_library::{Collected, Library, LibraryError, Sha512, Stored, Usage};
use std::collections::HashSet;
use std::future::{Future, poll_fn};
use std::path::Path;
use std::sync::Arc;
use std::task::Poll;

async fn add(library: &Library, content: &'static [u8]) -> Stored {
    library.add(content, None).await.unwrap()
}

/// Free everything that can be downloaded again, which is `downloadable`.
async fn collect_all(library: &Library, downloadable: &[Sha512]) -> Collected {
    let downloadable = downloadable.iter().copied().collect();
    library.collect(0, async |_| downloadable).await.unwrap()
}

async fn has(library: &Library, sha512: Sha512) -> bool {
    library.get(sha512).await.unwrap().is_some()
}

fn instance(root: &Path) -> Arc<Folder> {
    Arc::new(Folder::open(root).unwrap())
}

#[tokio::test]
async fn a_file_is_kept_once_and_placed_where_it_is_asked_for() {
    let (root, game) =
        (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let library = Library::open(root.path()).await.unwrap();
    let first = add(&library, b"sodium").await;
    let second = add(&library, b"sodium").await;
    assert_eq!(first.path, second.path);
    assert_eq!(first.sha512, Sha512::of(b"sodium"));
    assert_eq!(library.usage().await.unwrap(), Usage { files: 1, bytes: 6 });

    library
        .place(&first, &instance(game.path()), "mods/sodium.jar")
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(game.path().join("mods/sodium.jar")).unwrap(),
        b"sodium"
    );
}

#[tokio::test]
async fn content_that_is_not_what_was_expected_is_refused() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let expected = Sha512::of(b"sodium");
    let refused = library.add(&b"malware"[..], Some(expected)).await;
    assert!(matches!(refused, Err(LibraryError::WrongContent { .. })));
    assert_eq!(library.usage().await.unwrap(), Usage::default());
    assert_eq!(
        std::fs::read_dir(root.path().join("staging"))
            .unwrap()
            .count(),
        0
    );
}

#[tokio::test]
async fn a_downloaded_file_is_moved_in_when_it_is_what_was_expected() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let download = async |content: &[u8], expected: &[u8]| {
        std::fs::write(library.staging().join("mod.jar"), content).unwrap();
        library.take("mod.jar", Some(Sha512::of(expected))).await
    };

    let stored = download(b"sodium", b"sodium").await.unwrap();
    assert_eq!(std::fs::read(&stored.path).unwrap(), b"sodium");
    download(b"sodium", b"sodium").await.unwrap();
    let refused = download(b"broken", b"lithium").await;
    assert!(matches!(refused, Err(LibraryError::WrongContent { .. })));

    assert_eq!(library.usage().await.unwrap(), Usage { files: 1, bytes: 6 });
    assert_eq!(library.staging().read_dir().unwrap().count(), 0);
}

#[tokio::test]
async fn cleaning_up_keeps_what_is_used_and_what_is_nowhere_else() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let owned = add(&library, b"owned").await.sha512;
    library.retain("instance", &[owned]).await.unwrap();
    let private = add(&library, b"private").await.sha512;
    let Stored {
        sha512: unused,
        path: unused_path,
        ..
    } = add(&library, b"unused").await;
    let held = add(&library, b"held").await;

    let downloadable = [owned, unused, held.sha512];
    assert_eq!(
        collect_all(&library, &downloadable).await,
        Collected { files: 1, bytes: 6 }
    );
    assert!(!has(&library, unused).await);
    assert!(!unused_path.exists());
    for kept in [owned, private, held.sha512] {
        assert!(has(&library, kept).await);
    }

    let held_file = held.sha512;
    drop(held);
    library.release("instance", &[owned]).await.unwrap();
    assert_eq!(collect_all(&library, &downloadable).await.files, 2);
    assert!(!has(&library, held_file).await);
    assert!(has(&library, private).await);
}

#[tokio::test]
async fn cleaning_up_starts_with_the_longest_unused_and_stops_at_the_limit() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let first = add(&library, b"aaaa").await.sha512;
    let second = add(&library, b"bbbb").await.sha512;
    let third = add(&library, b"cccc").await.sha512;
    library.retain("instance", &[first]).await.unwrap();
    library.release("instance", &[first]).await.unwrap();

    let nothing = library
        .collect(12, async |_| panic!("asked with room to spare"))
        .await
        .unwrap();
    assert_eq!(nothing, Collected::default());
    let collected = library
        .collect(8, async |unused| unused.into_iter().collect())
        .await
        .unwrap();
    assert_eq!(collected, Collected { files: 1, bytes: 4 });
    assert!(!has(&library, second).await);

    // One that cannot be deleted leaves the others their room.
    let others = library
        .collect(4, async |_| HashSet::from([third]))
        .await
        .unwrap();
    assert_eq!(others, Collected::default());
    assert!(has(&library, first).await && has(&library, third).await);
}

#[tokio::test]
async fn a_file_with_two_owners_stays_until_both_let_go() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let shared = add(&library, b"shared").await.sha512;
    let other = add(&library, b"other").await.sha512;
    library.retain("a", &[shared, other]).await.unwrap();
    library.retain("b", &[shared]).await.unwrap();
    assert_eq!(library.owners().await.unwrap(), ["a", "b"]);

    library.replace("a", &HashSet::from([other])).await.unwrap();
    assert_eq!(collect_all(&library, &[shared, other]).await.files, 0);
    library.replace("b", &HashSet::new()).await.unwrap();
    assert_eq!(library.owners().await.unwrap(), ["a"]);
    assert_eq!(collect_all(&library, &[shared, other]).await.files, 1);
    assert!(!has(&library, shared).await && has(&library, other).await);
}

#[tokio::test]
async fn a_damaged_file_is_not_placed_and_adding_it_again_repairs_it() {
    let (root, game) =
        (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let library = Library::open(root.path()).await.unwrap();
    let stored = add(&library, b"sodium").await;
    std::fs::write(&stored.path, b"broken").unwrap();
    std::fs::write(game.path().join("sodium.jar"), b"old").unwrap();
    let folder = instance(game.path());

    let refused = library.place(&stored, &folder, "sodium.jar").await;
    assert!(matches!(refused, Err(LibraryError::Damaged(_))));
    assert_eq!(
        std::fs::read(game.path().join("sodium.jar")).unwrap(),
        b"old"
    );
    drop(stored);
    assert!(!has(&library, Sha512::of(b"sodium")).await);

    let repaired = add(&library, b"sodium").await;
    library
        .place(&repaired, &folder, "sodium.jar")
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(game.path().join("sodium.jar")).unwrap(),
        b"sodium"
    );

    std::fs::remove_file(&repaired.path).unwrap();
    assert!(!has(&library, repaired.sha512).await);
}

#[tokio::test]
async fn a_damaged_file_is_not_there_for_who_is_about_to_delete_another_copy() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let stored = add(&library, b"sodium").await;
    let sha512 = stored.sha512;
    assert!(library.get_checked(sha512).await.unwrap().is_some());

    std::fs::write(&stored.path, b"broken").unwrap();
    assert!(library.get_checked(sha512).await.unwrap().is_none());
    assert_eq!(
        std::fs::read(root.path().join("damaged").join(sha512.to_string()))
            .unwrap(),
        b"broken"
    );
}

/// Another program holding it says nothing about its bytes.
#[tokio::test]
async fn a_good_file_that_cannot_be_read_right_now_stays() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let stored = add(&library, b"sodium").await;
    let held = hold(&stored.path);
    if std::fs::File::open(&stored.path).is_ok() {
        // Root reads everything.
        return;
    }
    assert!(matches!(
        library.get_checked(stored.sha512).await,
        Err(LibraryError::Disk(_))
    ));
    drop(held);
    assert!(library.get_checked(stored.sha512).await.unwrap().is_some());
}

#[cfg(windows)]
fn hold(path: &Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::File::options()
        .read(true)
        .share_mode(0)
        .open(path)
        .unwrap()
}

#[cfg(unix)]
fn hold(path: &Path) -> impl Drop {
    use std::os::unix::fs::PermissionsExt;
    struct Closed(std::path::PathBuf);
    impl Drop for Closed {
        fn drop(&mut self) {
            let open = std::fs::Permissions::from_mode(0o644);
            std::fs::set_permissions(&self.0, open).unwrap();
        }
    }
    let closed = std::fs::Permissions::from_mode(0o000);
    std::fs::set_permissions(path, closed).unwrap();
    Closed(path.to_owned())
}

#[test]
fn a_cancelled_placement_changes_nothing_afterwards() {
    let (root, game) =
        (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    std::fs::write(game.path().join("sodium.jar"), b"old").unwrap();
    // One other thread, so that it does its work in the order it got it.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(1)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let library = Library::open(root.path()).await.unwrap();
        let stored = add(&library, b"sodium").await;
        let folder = instance(game.path());
        let (cancelled, wait) = std::sync::mpsc::channel::<()>();
        tokio::task::spawn_blocking(move || wait.recv());
        let mut placement =
            Box::pin(library.place(&stored, &folder, "sodium.jar"));
        poll_fn(|cx| {
            assert!(placement.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        drop(placement);
        cancelled.send(()).unwrap();
        tokio::task::spawn_blocking(|| ()).await.unwrap();
    });
    let left: Vec<_> = std::fs::read_dir(game.path())
        .unwrap()
        .map(|file| file.unwrap().file_name())
        .collect();
    assert_eq!(left, ["sodium.jar"]);
    assert_eq!(
        std::fs::read(game.path().join("sodium.jar")).unwrap(),
        b"old"
    );
}

#[tokio::test]
async fn a_library_remembers_its_files_even_without_its_database() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).await.unwrap();
    let private = add(&library, b"private").await.sha512;
    library.retain("instance", &[private]).await.unwrap();
    assert!(matches!(
        Library::open(root.path()).await,
        Err(LibraryError::InUse(_))
    ));
    drop(library);

    let library = Library::open(root.path()).await.unwrap();
    assert_eq!(library.owners().await.unwrap(), ["instance"]);
    assert!(has(&library, private).await);
    drop(library);

    let without_database = tempfile::tempdir().unwrap();
    std::fs::rename(
        root.path().join("files"),
        without_database.path().join("files"),
    )
    .unwrap();
    let library = Library::open(without_database.path()).await.unwrap();
    assert!(has(&library, private).await);
    assert_eq!(collect_all(&library, &[]).await.files, 0);
}
