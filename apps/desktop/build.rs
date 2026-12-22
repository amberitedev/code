fn main() {
    set_env();

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .codegen(tauri_build::CodegenContext::new()),
    )
    .expect("Failed to run tauri-build");
}

/// Account code reads Modrinth's URLs at compile time, from the settings file the engine's build
/// reads: `.env.<AMBERITE_ENV>`, `prod` unless set.
fn set_env() {
    println!("cargo::rerun-if-env-changed=AMBERITE_ENV");
    let name =
        std::env::var("AMBERITE_ENV").unwrap_or_else(|_| "prod".to_owned());
    let file = format!("../../packages/engine/.env.{name}");
    println!("cargo::rerun-if-changed={file}");
    let vars = dotenvy::from_path_iter(&file)
        .unwrap_or_else(|error| panic!("{file}: {error}"));
    for (name, value) in vars.flatten() {
        if name.starts_with("MODRINTH_") {
            println!("cargo::rustc-env={name}={value}");
        }
    }
}
