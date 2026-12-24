import { Button } from '@amberite/ui/components/base/buttons/Button'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	sharedInstance: {
		id: 'app.modal.install-to-play.shared-instance',
		defaultMessage: 'Shared instance',
	},
	viewContents: {
		id: 'app.modal.install-to-play.view-contents',
		defaultMessage: 'View contents',
	},
})

/**
 * What "Install to play" would install: its icon, its name, and what it runs on. With `onView`, a
 * button above it shows what it contains.
 */
export const InstallToPlayCard = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		icon,
		name,
		details,
		onView,
	}: {
		readonly intl: VIntl
		readonly icon: View.Content<M, R>
		readonly name: string
		readonly details: string
		readonly onView?: M | undefined
	},
) =>
	h.div
		.class('flex flex-col gap-2.5')
		.children(
			onView !== undefined &&
				h.div
					.class('flex items-center justify-between')
					.children(
						h.span
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.sharedInstance)),
						Button(h, { type: 'quiet' })
							.on('click', onView)
							.children(
								EyeIcon(h).attr('aria-hidden', 'true'),
								intl.formatMessage(messages.viewContents),
							),
					),
			h.div
				.class('card-surface flex items-center gap-3 border-0 bg-surface-2 p-3 shadow-none')
				.children(
					icon,
					h.div
						.class('flex min-w-0 flex-col gap-0.5')
						.children(
							h.span.class('truncate font-semibold text-contrast').children(name),
							h.span.class('truncate text-sm font-medium text-secondary').children(details),
						),
				),
		)
