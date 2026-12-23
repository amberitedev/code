import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../composables/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'

/** One filter in a sidebar: its name, an `action` and "Clear" beside it, and its options below. */
export const FilterSection = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		label,
		action,
		onClear,
		content,
	}: {
		readonly key: string
		readonly intl: VIntlFormatters
		readonly label: string
		readonly action?: View.Content<M, R> | undefined
		/** Left out while nothing is picked, which hides "Clear". */
		readonly onClear?: M | undefined
		readonly content: View.Content<M, R>
	},
) =>
	h.section
		.key(key)
		.class('px-4 py-2')
		.children(
			h.div
				.class('mb-2 flex h-6 items-center gap-2')
				.children(
					h.h3
						.class('m-0 min-w-0 flex-1 truncate text-base font-semibold text-contrast')
						.children(label),
					action,
					onClear !== undefined &&
						h.button
							.attr('type', 'button')
							.class(
								'cursor-pointer rounded border-none bg-transparent px-1 text-sm font-medium text-secondary transition-colors hover:text-contrast',
							)
							.on('click', onClear)
							.children(intl.formatMessage(commonMessages.clearButton)),
				),
			content,
		)
