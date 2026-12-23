import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { IconButton } from './buttons/IconButton.ts'
import { Collapsible } from './Collapsible.ts'

const types = {
	info: {
		border: 'border-[color-mix(in_srgb,var(--color-blue)_60%,transparent)]',
		header: 'bg-bg-blue',
		icon: 'text-brand-blue',
		button: 'blue',
		buttonHover: 'hover:bg-highlight-blue focus-visible:bg-highlight-blue',
	},
	warning: {
		border: 'border-[color-mix(in_srgb,var(--color-orange)_60%,transparent)]',
		header: 'bg-bg-orange',
		icon: 'text-brand-orange',
		button: 'orange',
		buttonHover: 'hover:bg-highlight-orange focus-visible:bg-highlight-orange',
	},
	critical: {
		border: 'border-[color-mix(in_srgb,var(--color-red)_60%,transparent)]',
		header: 'bg-bg-red',
		icon: 'text-brand-red',
		button: 'red',
		buttonHover: 'hover:bg-highlight-red focus-visible:bg-highlight-red',
	},
	success: {
		border: 'border-[color-mix(in_srgb,var(--color-brand)_60%,transparent)]',
		header: 'bg-brand-highlight',
		icon: 'text-brand',
		button: 'brand',
		buttonHover: 'hover:bg-brand-highlight focus-visible:bg-brand-highlight',
	},
} as const

/** An admonition whose body folds away under its header. The caller keeps `expanded`. */
export const CollapsibleAdmonition = <M, R = never>(
	h: Html.H<M>,
	{
		type,
		header,
		expanded,
		onToggle,
		body,
	}: {
		readonly type: keyof typeof types
		readonly header: string
		readonly expanded: boolean
		readonly onToggle: M
		readonly body: View.Content<M, R>
	},
) => {
	const look = types[type]
	return h.div
		.class(
			'flex flex-col overflow-hidden rounded-2xl border border-solid text-contrast',
			look.border,
		)
		.children(
			h.div
				.class(
					'flex w-full cursor-pointer items-center gap-6 p-4 transition-[padding] duration-300 ease-in-out',
					look.header,
					expanded && 'pb-2',
				)
				.on('click', onToggle)
				.children(
					h.div
						.class('flex flex-1 items-center gap-3')
						.children(
							TriangleAlertIcon(h).class('h-5 w-5 flex-none', look.icon),
							h.span.class('text-base font-semibold text-contrast').children(header),
						),
					h.div.class('-my-2 flex items-center gap-2').children(
						IconButton(h, {
							label: 'Toggle',
							type: 'quiet',
							color: look.button,
							interaction: 'none',
						})
							.class(look.buttonHover)
							.attr('aria-expanded', expanded ? 'true' : 'false')
							.on('click', onToggle)
							.children(
								ChevronDownIcon(h).class(
									'h-4 w-4 transition-transform duration-300',
									expanded && 'rotate-180',
								),
							),
					),
				),
			Collapsible(h, { props: { collapsed: !expanded }, slots: { body } }),
		)
}
