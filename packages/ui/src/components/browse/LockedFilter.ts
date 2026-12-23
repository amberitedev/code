import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { filterChipClass, filterChipTone, filterTextButtonClass } from './FilterChip.ts'

const messages = defineMessages({
	unlock: { id: 'browse.filters.unlock', defaultMessage: 'Unlock' },
})

/** Filter values set from outside, such as by the instance content is added to, and "Unlock". */
export const LockedFilter = <M>(
	h: Html.H<M>,
	{
		intl,
		labels,
		lockedText,
		onUnlock,
	}: {
		readonly intl: VIntlFormatters
		readonly labels: ReadonlyArray<string>
		/** Why it is locked, in each value's tooltip. */
		readonly lockedText: string
		readonly onUnlock: M
	},
) =>
	h.div.class('flex flex-wrap items-center gap-1.5').children(
		labels.map((label) =>
			Tooltip(h, {
				key: label,
				text: lockedText,
				trigger: h.button
					.attrs({ type: 'button', 'aria-disabled': 'true' })
					.class(filterChipClass, filterChipTone.included, 'cursor-default')
					.children(
						LockIcon(h).class('size-4 shrink-0').attr('aria-hidden', 'true'),
						h.span.class('truncate').children(label),
					),
			}),
		),
		h.button
			.key('unlock')
			.attr('type', 'button')
			.class(filterTextButtonClass)
			.on('click', onUnlock)
			.children(
				LockOpenIcon(h).class('size-4').attr('aria-hidden', 'true'),
				intl.formatMessage(messages.unlock),
			),
	)
