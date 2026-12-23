import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/** What "Install to play" would install: its icon, its name, and what it runs on. */
export const InstallToPlayCard = <M, R = never>(
	h: Html.H<M>,
	{
		icon,
		name,
		details,
	}: {
		readonly icon: View.Content<M, R>
		readonly name: string
		readonly details: string
	},
) =>
	h.div
		.class('flex items-center gap-3 rounded-2xl bg-surface-2 p-3')
		.children(
			icon,
			h.div
				.class('flex min-w-0 flex-col gap-0.5')
				.children(
					h.span.class('truncate font-semibold text-contrast').children(name),
					h.span.class('truncate text-sm font-medium text-secondary').children(details),
				),
		)
