//! An instance's content as text to share when asking for help, and as data for a debug export.

use serde::Serialize;

use crate::Engine;
use crate::saved::Freshness;
use crate::state::{
    ContentItem, InstanceMetadata, LinkedModpackInfo, ProjectType,
};

rsfx::import!({ ContentListFormat } from "@amberite/contracts/engine");

#[derive(Debug, Serialize)]
pub struct InstanceContentSnapshot {
    linked_modpack: Option<LinkedModpackInfo>,
    modpack_content: Vec<ContentItem>,
    content: Vec<ContentItem>,
}

impl InstanceContentSnapshot {
    pub async fn load(
        state: &Engine,
        instance_id: &str,
    ) -> crate::Result<Self> {
        let (content, modpack_content) = tokio::try_join!(
            state.modrinth_content.list_content(
                instance_id,
                None,
                Freshness::Any
            ),
            super::get_linked_modpack_content(
                state,
                instance_id,
                Freshness::Any
            ),
        )?;
        // Offline the pack's page may be unknown; its files still list.
        let linked_modpack =
            super::get_linked_modpack_info(state, instance_id, Freshness::Any)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(
                        "Listing content without its modpack's name: {error:#}"
                    );
                    None
                });
        Ok(Self {
            linked_modpack,
            modpack_content,
            content,
        })
    }

    fn items(&self) -> impl Iterator<Item = &ContentItem> {
        self.modpack_content.iter().chain(&self.content)
    }

    fn modpack_url(&self) -> Option<String> {
        self.linked_modpack.as_ref().map(|modpack| {
            let project = &modpack.project;
            let slug = project.slug.as_ref().and_then(Option::as_ref);
            format!(
                "https://modrinth.com/{}/{}",
                project.project_type,
                slug.unwrap_or(&project.id)
            )
        })
    }

    /// The modpack, then every file: its name, and its Modrinth page if it has one.
    fn entries(&self) -> impl Iterator<Item = (&str, Option<String>)> {
        self.linked_modpack
            .iter()
            .map(|modpack| (modpack.project.title.as_str(), self.modpack_url()))
            .chain(
                self.items()
                    .map(|item| (display_name(item), item_url(item))),
            )
    }

    pub(crate) fn format(
        &self,
        metadata: &InstanceMetadata,
        format: ContentListFormat,
    ) -> String {
        let lines: Vec<String> = match format {
            ContentListFormat::Detailed => self.detailed(metadata),
            ContentListFormat::Names => {
                self.entries().map(|(name, _)| name.to_owned()).collect()
            }
            ContentListFormat::FileNames => {
                self.items().map(|item| item.file_name.clone()).collect()
            }
            ContentListFormat::Urls => {
                self.entries().filter_map(|(_, url)| url).collect()
            }
            ContentListFormat::Markdown => self
                .entries()
                .map(|(name, url)| match url {
                    Some(url) => format!("[{name}]({url})"),
                    None => name.to_owned(),
                })
                .collect(),
        };
        lines.join("\n")
    }

    fn detailed(&self, metadata: &InstanceMetadata) -> Vec<String> {
        let content_set = &metadata.applied_content_set;
        let total = self.items().count();
        let disabled = self.items().filter(|item| !item.enabled).count();
        let loader_version = content_set
            .loader_version
            .as_ref()
            .map(|version| format!(" {version}"))
            .unwrap_or_default();
        let mut lines = vec![
            metadata.instance.name.clone(),
            format!(
                "Minecraft {} · {}{loader_version}",
                content_set.game_version,
                content_set.loader.display_name(),
            ),
            if disabled > 0 {
                format!("{total} files ({disabled} disabled)")
            } else {
                format!("{total} files")
            },
        ];

        if let Some(modpack) = &self.linked_modpack {
            lines.push(String::new());
            lines.push(match &modpack.version {
                Some(version) => format!(
                    "Modpack: {} {}",
                    modpack.project.title, version.version_number
                ),
                None => format!("Modpack: {}", modpack.project.title),
            });
            lines.extend(
                self.modpack_url().map(|url| format!("  Link:    {url}")),
            );
        }

        let has_modpack =
            self.linked_modpack.is_some() || !self.modpack_content.is_empty();
        push_groups(
            &mut lines,
            &self.modpack_content,
            if has_modpack { "Modpack: " } else { "" },
        );
        push_groups(
            &mut lines,
            &self.content,
            if has_modpack { "Added: " } else { "" },
        );
        lines
    }
}

fn display_name(item: &ContentItem) -> &str {
    item.project
        .as_ref()
        .map(|project| project.title.as_str())
        .or_else(|| item.embedded_metadata.as_ref()?.name.as_deref())
        .unwrap_or(&item.file_name)
}

fn item_url(item: &ContentItem) -> Option<String> {
    item.project.as_ref().map(|project| {
        format!(
            "https://modrinth.com/{}/{}",
            item.project_type.get_name(),
            project.slug.as_ref().unwrap_or(&project.id)
        )
    })
}

fn push_groups(lines: &mut Vec<String>, items: &[ContentItem], label: &str) {
    // `ProjectType::iterator` leaves plugins out, which only a server runs.
    for project_type in ProjectType::iterator().chain([ProjectType::Plugin]) {
        let mut group: Vec<_> = items
            .iter()
            .filter(|item| item.project_type == project_type)
            .collect();
        if group.is_empty() {
            continue;
        }
        group.sort_by_key(|item| display_name(item).to_lowercase());
        lines.push(String::new());
        lines.push(format!(
            "== {label}{} ({}) ==",
            project_type.plural_display_name(),
            group.len()
        ));
        for item in group {
            lines.push(String::new());
            lines.push(if item.enabled {
                display_name(item).to_owned()
            } else {
                format!("{} (disabled)", display_name(item))
            });
            let version = item
                .version
                .as_ref()
                .map(|version| version.version_number.as_str())
                .or_else(|| {
                    item.embedded_metadata.as_ref()?.version.as_deref()
                });
            lines
                .extend(version.map(|version| format!("  Version: {version}")));
            lines.push(format!("  File:    {}", item.file_name));
            lines.push(format!("  SHA-1:   {}", item.id));
            lines.extend(item_url(item).map(|url| format!("  Link:    {url}")));
        }
    }
}

/// The instance's content as text, in the shape `format` names.
#[tracing::instrument(skip(state))]
pub async fn get_content_list(
    state: &Engine,
    instance_id: &str,
    format: ContentListFormat,
) -> crate::Result<String> {
    let metadata = super::get(state, instance_id).await?.ok_or_else(|| {
        crate::ErrorKind::InputError(format!(
            "Instance {instance_id} does not exist"
        ))
    })?;
    let snapshot = InstanceContentSnapshot::load(state, instance_id).await?;
    Ok(snapshot.format(&metadata, format))
}
