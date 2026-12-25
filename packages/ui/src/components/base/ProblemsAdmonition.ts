import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import LightBulbIcon from '@modrinth/assets/icons/light-bulb.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

import { IconButton } from './buttons/IconButton.ts'
import { Collapsible } from './Collapsible.ts'

export interface Problem {
	readonly title: string
	readonly descriptions: ReadonlyArray<string>
}

const border = 'border-[color-mix(in_srgb,var(--color-red)_60%,transparent)]'
const hover = 'hover:bg-highlight-red focus-visible:bg-highlight-red'

/**
 * A red admonition listing problems, each with its solutions, folded under its header and
 * dismissible. The caller keeps `expanded`. Modrinth's critical `CollapsibleAdmonition` with items.
 */
export const ProblemsAdmonition = <M>(
	h: Html.H<M>,
	{
		header,
		items,
		expanded,
		onToggle,
		onDismiss,
	}: {
		readonly header: string
		readonly items: ReadonlyArray<Problem>
		readonly expanded: boolean
		readonly onToggle: M
		readonly onDismiss: M
	},
) =>
	h.div
		.class('card-surface flex flex-col overflow-hidden bg-transparent text-contrast', border)
		.children(
			// The header takes every click, the chevron's too. Dismissing also folds it, unseen.
			h.div
				.class(
					'flex w-full cursor-pointer items-center gap-6 bg-bg-red p-4 transition-[padding] duration-300 ease-in-out',
					expanded && 'pb-2',
				)
				.on('click', onToggle)
				.children(
					h.div
						.class('flex flex-1 items-center gap-3')
						.children(
							TriangleAlertIcon(h).class('h-5 w-5 flex-none text-brand-red'),
							h.span.class('text-base font-semibold text-contrast').children(header),
						),
					h.div.class('-my-2 flex items-center gap-2').children(
						IconButton(h, { label: 'Toggle', type: 'quiet', color: 'red', interaction: 'none' })
							.class(hover)
							.attr('aria-expanded', expanded ? 'true' : 'false')
							.children(
								ChevronDownIcon(h).class(
									'h-4 w-4 transition-transform duration-300',
									expanded && 'rotate-180',
								),
							),
						IconButton(h, { label: 'Dismiss', type: 'quiet', color: 'red', interaction: 'none' })
							.class(hover)
							.on('click', onDismiss)
							.children(XIcon(h).class('h-4 w-4')),
					),
				),
			Collapsible(h, {
				props: { collapsed: !expanded },
				slots: {
					body: items.map((item, index) =>
						h.div
							.key(String(index))
							.class(
								'flex flex-col gap-1 border-x-0 border-b-0 border-t border-solid bg-bg-red p-4',
								border,
							)
							.children(
								h.p.class('m-0 text-base font-semibold text-contrast').children(item.title),
								...item.descriptions.map((description) =>
									h.div
										.class('flex items-start gap-1.5')
										.children(
											LightBulbIcon(h).class('mt-0.5 h-5 w-5 flex-none text-brand-red'),
											h.span.class('text-base text-contrast/85').children(description),
										),
								),
							),
					),
				},
			}),
		)
