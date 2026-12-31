//! Downloads real Javas, so these run only when asked: `cargo test -p copal-run --test java`
#![allow(
    clippy::disallowed_methods,
    reason = "no crash cuts off a test's files"
)]

use std::{env, fs};

use copal_run::Java;
use futures::future::join_all;

#[tokio::test]
async fn installs_each_java_minecraft_needs() {
    let folder =
        env::temp_dir().join(format!("copal-run-java-{}", std::process::id()));
    join_all([8, 17, 21, 25].map(async |major| {
        let mut last = (0, 0);
        let java =
            Java::install(major, &folder, |done, total| last = (done, total))
                .await
                .unwrap();
        assert_eq!(java.major, major);
        assert_eq!(last.0, last.1);
        assert!(last.0 > 10_000_000, "{last:?}");
    }))
    .await;

    let ours = |found: Vec<Java>| {
        let mut majors: Vec<u32> = found
            .iter()
            .filter(|java| java.path.starts_with(&folder))
            .map(|java| java.major)
            .collect();
        majors.sort_unstable();
        majors
    };
    assert_eq!(ours(Java::find(&folder).await), [8, 17, 21, 25]);

    let again = Java::install(8, &folder, |_, _| panic!("it is already there"))
        .await
        .unwrap();
    let home = again
        .path
        .ancestors()
        .find(|path| path.parent() == Some(&folder));
    // As when the computer goes off while unpacking.
    let name = home.unwrap().file_name().unwrap().to_str().unwrap();
    fs::write(folder.join(format!("{name}.incomplete")), "").unwrap();
    assert_eq!(ours(Java::find(&folder).await), [17, 21, 25]);
    let mut downloaded = false;
    let repaired = Java::install(8, &folder, |_, _| downloaded = true)
        .await
        .unwrap();
    assert!(downloaded);
    assert_eq!(repaired, again);
    assert_eq!(ours(Java::find(&folder).await), [8, 17, 21, 25]);

    // As when a virus scanner took a file. It may still run a server, so it stays where it is.
    let bin = repaired.path.parent().unwrap();
    fs::remove_file(bin.with_file_name("lib").join("rt.jar")).unwrap();
    assert_eq!(ours(Java::find(&folder).await), [17, 21, 25]);
    let beside = Java::install(8, &folder, |_, _| ()).await.unwrap();
    assert_ne!(beside.path, repaired.path);
    assert!(repaired.path.exists());
    assert_eq!(ours(Java::find(&folder).await), [8, 17, 21, 25]);
    let again = Java::install(8, &folder, |_, _| panic!("it is there")).await;
    assert_eq!(again.unwrap(), beside);

    let bin = beside.path.parent().unwrap();
    assert_eq!(Java::check(bin).await.unwrap(), beside);

    fs::remove_file(&beside.path).unwrap();
    let third = Java::install(8, &folder, |_, _| ()).await.unwrap();
    assert_ne!(third.path, beside.path);
    assert!(bin.exists());

    if cfg!(windows) {
        fs::remove_file(third.path.with_file_name("javaw.exe")).unwrap();
        let fourth = Java::install(8, &folder, |_, _| ()).await.unwrap();
        assert_ne!(fourth.path, third.path);
        assert!(fourth.path.with_file_name("javaw.exe").exists());
    }

    fs::remove_dir_all(&folder).unwrap();
}

#[tokio::test]
async fn says_what_is_wrong_with_something_else() {
    let error = Java::check(&env::current_exe().unwrap()).await.unwrap_err();
    assert!(
        error.to_string().contains("it is another program"),
        "{error}"
    );
    let error = Java::check(&env::temp_dir().join("nothing-here"))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("(os error 2)"), "{error}");
}
