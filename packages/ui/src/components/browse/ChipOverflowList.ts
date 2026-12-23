import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { AnimateHeight } from '../../composables/animated-size.ts'
import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { filterTextButtonClass } from './FilterChip.ts'

const messages = defineMessages({
	showMoreCount: { id: 'button.show-more-count', defaultMessage: '{count} more' },
})

/** Chips in rows, with "3 more" after them while `hiddenCount` others are left out. */
export const ChipOverflowList = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		chips,
		hiddenCount,
		expanded,
		onToggle,
	}: {
		readonly intl: VIntlFormatters
		/** The chips to show now: all of them while `expanded`. */
		readonly chips: View.Children<M, R>
		/** How many chips "Show less" hides. The button is left out at zero. */
		readonly hiddenCount: number
		readonly expanded: boolean
		readonly onToggle: M
	},
) =>
	h.div
		.class('flex flex-wrap gap-1.5 overflow-y-clip')
		.onMount(AnimateHeight({}))
		.children(
			chips,
			hiddenCount > 0 &&
				h.button
					.key('more')
					.attrs({ type: 'button', 'aria-expanded': expanded ? 'true' : 'false' })
					.class(filterTextButtonClass)
					.on('click', onToggle)
					.children(
						expanded
							? intl.formatMessage(commonMessages.showLessButton)
							: intl.formatMessage(messages.showMoreCount, { count: hiddenCount }),
					),
		)
