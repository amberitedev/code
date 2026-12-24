import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { Button } from './buttons/Button.ts'

type StackedAdmonitionType = 'info' | 'warning' | 'critical' | 'success'

const messages = defineMessages({
	alertCount: {
		id: 'ui.stacked-admonitions.alert-count',
		defaultMessage: '{count, plural, one {# alert} other {# alerts}}',
	},
	dismissAll: { id: 'ui.stacked-admonitions.dismiss-all', defaultMessage: 'Dismiss all' },
})

const placeholderClasses: Record<StackedAdmonitionType, string> = {
	info: 'border-[color-mix(in_srgb,var(--color-blue)_40%,transparent)] bg-bg-blue',
	warning: 'border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-bg-orange',
	critical: 'border-[color-mix(in_srgb,var(--color-red)_40%,transparent)] bg-bg-red',
	success: 'border-[color-mix(in_srgb,var(--color-green)_40%,transparent)] bg-bg-green',
}

const MAX_BEHIND = 2

/**
 * Admonitions as one pile, the first in front and up to two peeking out behind it, which the
 * header opens into a list. One alone shows as itself. The caller keeps `expanded`.
 */
export const StackedAdmonitions = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		items,
		expanded,
		onToggle,
		onDismissAll,
	}: {
		readonly intl: VIntl
		readonly items: ReadonlyArray<{
			readonly id: string
			readonly type: StackedAdmonitionType
			readonly content: View.Content<M, R>
		}>
		readonly expanded: boolean
		readonly onToggle: M
		/** Leaves "Dismiss all" out when undefined. */
		readonly onDismissAll: M | undefined
	},
) => {
	const card = ({ id, content }: (typeof items)[number]) =>
		h.div.key(id).class('rounded-2xl bg-bg').children(content)
	const [front] = items
	if (front === undefined) return null
	if (items.length === 1) return h.div.class('w-full').children(card(front))

	const behind = items.slice(1, MAX_BEHIND + 1)
	return h.div.class('w-full').children(
		h.div.class('flex items-center justify-between pb-2').children(
			Button(h, { type: 'quiet' })
				.attr('aria-expanded', expanded ? 'true' : 'false')
				.on('click', onToggle)
				.children(
					ChevronDownIcon(h)
						.class('h-4 w-4 transition-transform duration-200', !expanded && '-rotate-90')
						.attr('aria-hidden', 'true'),
					intl.formatMessage(messages.alertCount, { count: items.length }),
				),
			onDismissAll !== undefined &&
				Button(h, { type: 'quiet' })
					.on('click', onDismissAll)
					.children(
						XIcon(h).class('h-4 w-4').attr('aria-hidden', 'true'),
						intl.formatMessage(messages.dismissAll),
					),
		),
		expanded
			? h.div.key('expanded').class('flex flex-col gap-3').children(items.map(card))
			: h.div
					.key('collapsed')
					.class(
						'relative pb-[calc(var(--peek)*var(--behind))] transition-[padding] duration-200 [--peek:8px] [--step:0.04] hover:[--peek:16px] hover:[--step:0.025]',
					)
					.style({ '--behind': String(behind.length) })
					.children(
						h.div.key(front.id).class('relative z-[3]').children(card(front)),
						h.div
							.class('absolute inset-x-0 top-0 bottom-[calc(var(--peek)*var(--behind))]')
							.attr('aria-hidden', 'true')
							.on('click', onToggle)
							.children(
								behind.map((item, index) =>
									h.div
										.key(item.id)
										.class(
											'absolute inset-0 origin-top cursor-pointer rounded-2xl bg-bg transition-transform duration-200 [transform:translateY(calc(var(--peek)*var(--depth)))_scale(calc(1-var(--step)*var(--depth)))]',
										)
										.style({ '--depth': String(index + 1), zIndex: String(MAX_BEHIND - index) })
										.children(
											h.div.class(
												'absolute inset-0 rounded-2xl border border-solid',
												placeholderClasses[item.type],
											),
										),
								),
							),
					),
	)
}
