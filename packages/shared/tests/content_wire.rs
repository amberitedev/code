//! The JSON of the content and icon types, which the database holds and Apps and Cores exchange.

use rsfx::schema::Schema;
use serde::{Serialize, de::DeserializeOwned};

rsfx::import!({
    ContentType, ResolutionPreferences, ResolveContentPlan, SkippedContent
} from "@amberite/contracts/engine");
rsfx::import!({ IconBackground, IconConfig } from "@amberite/contracts/icons");

use shared::content::{content_type_name, parse_content_type};

fn keeps<T: Schema + Serialize + DeserializeOwned + 'static>(json: &str) {
    let value: T = serde_json::from_str(json).unwrap();
    assert_eq!(serde_json::to_string(&value).unwrap(), json);
}

#[test]
fn a_content_type_is_its_name() {
    for name in [
        "mod",
        "plugin",
        "datapack",
        "resourcepack",
        "shader",
        "modpack",
    ] {
        keeps::<ContentType>(&format!("\"{name}\""));
        assert_eq!(content_type_name(&parse_content_type(name).unwrap()), name);
    }
    assert_eq!(
        parse_content_type("shaderpack").unwrap_err().to_string(),
        "unknown content type `shaderpack`"
    );
}

#[test]
fn icons_keep_their_json() {
    keeps::<IconBackground>(r##"{"type":"color","value":"#c78aff"}"##);
    keeps::<IconConfig>(
        r##"{"background":{"type":"linear-top-down-gradient","top_color":"#D62E63","bottom_color":"#F95C62"},"symbol":"grass_block"}"##,
    );
}

#[test]
fn an_icon_with_a_bad_color_or_symbol_is_refused() {
    let icon = |color: &str, symbol: &str| {
        serde_json::from_value::<IconConfig>(serde_json::json!({
            "background": { "type": "color", "value": color },
            "symbol": symbol,
        }))
        .is_ok()
    };
    assert!(icon("#c78aff", "dusk_block"));
    assert!(!icon("purple", "dusk_block"));
    assert!(!icon("#+12345", "dusk_block"));
    assert!(!icon("#c78aff", "dusk-block"));
    assert!(!icon("#c78aff", ""));
    assert!(!icon("#c78aff", &"a".repeat(65)));
}

#[test]
fn install_plans_keep_their_json() {
    keeps::<ResolutionPreferences>(
        r#"{"game_versions":["1.21.1"],"loaders":["fabric"]}"#,
    );
    let empty: ResolutionPreferences = serde_json::from_str("{}").unwrap();
    assert_eq!(
        serde_json::to_string(&empty).unwrap(),
        r#"{"game_versions":[],"loaders":[]}"#
    );
    keeps::<ResolveContentPlan>(
        r#"{"primary":{"project_id":"p","version_id":"v","dependent_on_version_id":null},"dependencies":[{"project_id":"q","version_id":"w","dependent_on_version_id":"v"}],"skipped":[{"project_id":"r","version_id":null,"dependent_on_version_id":"v","reason":"quilt_fabric_api"}]}"#,
    );
    for reason in [
        "already_installed",
        "duplicate_project",
        "conflicting_dependency",
        "no_compatible_version",
        "missing_version",
        "quilt_fabric_api",
    ] {
        keeps::<SkippedContent>(&format!(
            r#"{{"project_id":"r","version_id":"x","dependent_on_version_id":null,"reason":"{reason}"}}"#
        ));
    }
}
