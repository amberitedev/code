use futures::Stream;

use crate::state::Desktop;

use super::state::{
    OnboardingChecklist, OnboardingChecklistItem, get_onboarding_checklist,
    mark_onboarding_checklist_item,
};

/// The key each checked-off step invalidates.
const KEY: &str = "onboarding";

/// The checklist now, then after each step.
pub fn watch(
    state: &Desktop,
) -> impl Stream<Item = engine::Result<OnboardingChecklist>> + Send + use<> {
    let reader = state.clone();
    state.pool().reactive([KEY], move || {
        let state = reader.clone();
        async move { get_onboarding_checklist(state.db()).await }
    })
}

#[tracing::instrument(skip(state))]
pub async fn mark_created_instance(state: &Desktop) -> engine::Result<()> {
    mark(state, OnboardingChecklistItem::CreatedInstance).await
}

pub async fn mark_logged_into_minecraft(state: &Desktop) -> engine::Result<()> {
    mark(state, OnboardingChecklistItem::LoggedIntoMinecraft).await
}

pub async fn mark_logged_into_modrinth(state: &Desktop) -> engine::Result<()> {
    mark(state, OnboardingChecklistItem::LoggedIntoModrinth).await
}

async fn mark(
    state: &Desktop,
    item: OnboardingChecklistItem,
) -> engine::Result<()> {
    mark_onboarding_checklist_item(item, state.db()).await?;
    state.pool().reactivity().invalidate([KEY]);
    Ok(())
}
