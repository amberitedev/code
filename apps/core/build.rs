fn main() {
    // `sqlx::migrate!` embeds the migrations at compile time: rebuild when one changes.
    println!("cargo:rerun-if-changed=migrations");

    // The release workflow gives the Bubblewrap to put inside the Core for Linux, built by
    // `scripts/build-bubblewrap.sh`. A build without it uses the one of the system.
    println!("cargo:rustc-check-cfg=cfg(own_bubblewrap)");
    println!("cargo:rerun-if-env-changed=CORE_BUBBLEWRAP");
    if let Some(path) = std::env::var_os("CORE_BUBBLEWRAP") {
        let path = path.to_str().expect("CORE_BUBBLEWRAP is a path in UTF-8");
        println!("cargo:rerun-if-changed={path}");
        println!("cargo:rustc-cfg=own_bubblewrap");
    }
}
