import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import { Component, Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { Button } from './buttons/Button.ts'
import { Collapsible } from './Collapsible.ts'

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

const Shown = Mount.make('FoldStack', {}, () => Effect.succeed(Component.noop))

/**
 * Admonitions as one pile, the first in front and up to two peeking out behind it, which the
 * header, or a click on the pile, opens into a list. One alone shows as itself, and folds the pile
 * for the next. The caller keeps `expanded`.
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
	const [front, ...rest] = items
	if (front === undefined || rest.length === 0)
		return [
			expanded &&
				h.span
					.key('fold')
					.attr('hidden', '')
					.onMount(Shown().pipe(Mount.map(() => onToggle))),
			front && h.div.key('alone').class('w-full').children(card(front)),
		]

	const behind = rest.slice(0, MAX_BEHIND)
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
		h.div
			.class(
				'relative transition-[padding] duration-300 ease-out motion-reduce:transition-none [--pad:0px] [--peek:8px] [--step:0.04]',
				!expanded &&
					'pb-[calc(var(--peek)*var(--behind)+var(--pad))] hover:[--pad:6px] hover:[--peek:16px] hover:[--step:0.025]',
			)
			.style({ '--behind': String(behind.length) })
			.on('click', onToggle)
			.children(
				h.div
					.key(front.id)
					.class('relative isolate')
					.children(
						card(front),
						behind.map((item, index) =>
							h.div
								.key(item.id)
								.attr('aria-hidden', 'true')
								.class(
									'absolute inset-0 origin-top rounded-2xl bg-bg transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none [transform:translateY(calc(var(--peek)*var(--depth)))_scale(calc(1-var(--step)*var(--depth)))]',
									expanded && 'pointer-events-none opacity-0',
								)
								.style({ '--depth': String(index + 1), zIndex: String(-1 - index) })
								.children(
									h.div.class(
										'absolute inset-0 rounded-2xl border border-solid',
										placeholderClasses[item.type],
									),
								),
						),
					),
				Collapsible(h, {
					key: 'rest',
					props: { collapsed: !expanded, overflowVisible: true, unmountFolded: true },
					slots: { body: h.div.class('flex flex-col gap-3 pt-3').children(rest.map(card)) },
				}),
			),
	)
}
