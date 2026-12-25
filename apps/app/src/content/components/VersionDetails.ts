import type { Version } from '@amberite/contracts/modrinth'
import { renderHighlightedString } from '@amberite/shared/highlight'
import { ProjectPageDescription } from '@amberite/ui/components/project/ProjectPageDescription'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import FileTextIcon from '@modrinth/assets/icons/file-text.svg?view'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	noChangelog: {
		id: 'instances.updater-modal.no-changelog',
		defaultMessage: 'No changelog provided for this version.',
	},
})

const channelClass = (channel: string) =>
	channel === 'release'
		? 'bg-highlight-green border-green text-green'
		: channel === 'beta'
			? 'bg-highlight-orange border-brand-orange text-brand-orange'
			: 'bg-highlight-red border-brand-red text-brand-red'

/** A version's number, channel, date and changelog, beside a list that picks one. */
export const VersionDetails = <M>(
	h: Html.H<M>,
	{
		intl,
		version,
		gameVersions = version.gameVersions[0],
	}: {
		readonly intl: VIntl
		readonly version: Version
		/** The Minecraft versions to name, in place of only the first. */
		readonly gameVersions?: string | undefined
	},
) =>
	h.div
		.key(`details:${version.id}`)
		.class('relative flex min-h-0 min-w-0 flex-1 flex-col')
		.children(
			h.div
				.class('bg-bg p-4')
				.children(
					h.div
						.class('flex flex-col gap-1.5')
						.children(
							h.div
								.class('flex items-center justify-between')
								.children(
									h.div
										.class('flex items-center gap-2')
										.children(
											h.span
												.class('text-xl font-semibold text-contrast')
												.children(version.versionNumber),
											h.span
												.class(
													'flex shrink-0 items-center rounded-full border border-solid px-2.5 py-0.5 text-sm font-medium',
													channelClass(version.versionType),
												)
												.children(
													version.versionType.replace(/^./, (first) => first.toUpperCase()),
												),
										),
									h.span
										.class('font-medium text-primary')
										.children(
											new Intl.DateTimeFormat(intl.locale, { dateStyle: 'long' }).format(
												version.datePublished.epochMilliseconds,
											),
										),
								),
							h.div
								.class('flex items-center gap-2')
								.children(
									h.div
										.class('flex items-center gap-2')
										.children(
											FileTextIcon(h).class('h-6 w-6 text-primary'),
											h.span
												.class('font-medium text-primary')
												.children(intl.formatMessage(commonMessages.changelogLabel)),
										),
									h.span.class('h-1.5 w-1.5 rounded-full bg-divider'),
									h.span
										.class('font-medium text-primary')
										.children(
											[version.loaders[0] && formatLoaderLabel(version.loaders[0]), gameVersions]
												.filter(Boolean)
												.join(' '),
										),
								),
						),
				),
			h.div.class('h-px bg-divider'),
			h.div
				.class('min-h-0 flex-1 overflow-y-auto bg-bg p-4 pb-14 [&_ul]:pl-5')
				.children(
					version.changelog
						? ProjectPageDescription(h, { html: renderHighlightedString(version.changelog) })
						: h.div
								.class('italic text-secondary')
								.children(intl.formatMessage(messages.noChangelog)),
				),
			h.div.class(
				'pointer-events-none absolute bottom-0 left-0 right-0 h-14 bg-gradient-to-t from-bg to-transparent',
			),
		)
