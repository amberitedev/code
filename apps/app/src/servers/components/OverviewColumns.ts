import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	console: { id: 'servers.manage.console', defaultMessage: 'Console' },
})

/** The console beside the activity log, or above it where both don't fit. */
export const OverviewColumns = <M, R>(
	h: Html.H<M>,
	{
		intl,
		console,
		activity,
	}: {
		readonly intl: VIntl
		readonly console: View.Content<M, R>
		readonly activity: View.Content<M, R>
	},
) =>
	h.div
		.class('@container')
		.children(
			h.div
				.class('grid grid-cols-1 items-start gap-4 @[1000px]:grid-cols-2')
				.children(
					h.div
						.class('flex h-[max(34rem,calc(100svh-31rem))] min-w-0 flex-col gap-2')
						.children(
							h.span
								.class('shrink-0 text-2xl font-semibold text-contrast')
								.children(intl.formatMessage(messages.console)),
							console,
						),
					h.div.class('min-w-0').children(activity),
				),
		)
