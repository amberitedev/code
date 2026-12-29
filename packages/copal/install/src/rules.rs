//! The rules that decide whether a library or an argument is for this computer.

use crate::meta::minecraft::{Rule, RuleAction};
use crate::platform::os_rule;

/// What a game opens by itself once it starts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum QuickPlay {
    #[default]
    None,
    World,
    Server,
}

// All nones -> disallowed
// 1+ true -> allowed
// 1+ false -> disallowed
pub fn parse_rules(
    rules: &[Rule],
    java_arch: &str,
    quick_play: QuickPlay,
    minecraft_updated: bool,
) -> bool {
    let mut x = rules
        .iter()
        .map(|x| parse_rule(x, java_arch, quick_play, minecraft_updated))
        .collect::<Vec<Option<bool>>>();

    if rules
        .iter()
        .all(|x| matches!(x.action, RuleAction::Disallow))
    {
        x.push(Some(true))
    }

    !(x.iter().any(|x| x == &Some(false)) || x.iter().all(|x| x.is_none()))
}

// if anything is disallowed, it should NOT be included
// if anything is not disallowed, it shouldn't factor in final result
// if anything is not allowed, it should NOT be included
// if anything is allowed, it should be included
fn parse_rule(
    rule: &Rule,
    java_arch: &str,
    quick_play: QuickPlay,
    minecraft_updated: bool,
) -> Option<bool> {
    let res = match rule {
        Rule { os: Some(os), .. } => os_rule(os, java_arch, minecraft_updated),
        Rule {
            features: Some(features),
            ..
        } => {
            !features.is_demo_user.unwrap_or(true)
                || features.has_custom_resolution.unwrap_or(false)
                || !features.has_quick_plays_support.unwrap_or(true)
                || (features.is_quick_play_singleplayer.unwrap_or(false)
                    && quick_play == QuickPlay::World)
                || (features.is_quick_play_multiplayer.unwrap_or(false)
                    && quick_play == QuickPlay::Server)
                || !features.is_quick_play_realms.unwrap_or(true)
        }
        _ => return Some(true),
    };

    match rule.action {
        RuleAction::Allow => {
            if res {
                Some(true)
            } else {
                Some(false)
            }
        }
        RuleAction::Disallow => {
            if res {
                Some(false)
            } else {
                None
            }
        }
    }
}
