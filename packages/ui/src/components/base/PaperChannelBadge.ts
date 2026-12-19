import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../composables/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'

/** The alpha or beta badge of a Paper build, or nothing for a stable one. */
export const PaperChannelBadge = <M>(
	h: Html.H<M>,
	{
		intl,
		channel,
		affix = false,
	}: {
		readonly intl: VIntlFormatters
		readonly channel: 'ALPHA' | 'BETA' | null | undefined
		/** When true, prevents the badge from shrinking in flex rows (e.g. search field affix). */
		readonly affix?: boolean
	},
) =>
	channel === 'ALPHA'
		? h.span
				.key('alpha')
				.class('rounded-full bg-bg-red px-2 text-sm font-bold text-red', affix && 'shrink-0')
				.children(intl.formatMessage(commonMessages.alpha))
		: channel === 'BETA'
			? h.span
					.key('beta')
					.class(
						'rounded-full bg-bg-orange px-2 text-sm font-bold text-orange',
						affix && 'shrink-0',
					)
					.children(intl.formatMessage(commonMessages.beta))
			: null
