import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../../composables/i18n.ts'
import { getTagMessage, sortTagsForDisplay } from '../../../utils/tag-messages.ts'
import { TagItem } from '../../base/TagItem.ts'
import { FormattedTag } from '../../base/FormattedTag.ts'
import { TagTagItem } from '../../base/TagTagItem.ts'
import { Tooltip } from '../../floating/Tooltip.ts'

/** The first `maxTags` of a card's tags in display order, then "+N", whose tooltip shows the rest. */
export const ProjectCardTags = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		tags,
		extraTags = [],
		excludeLoaders = false,
		deprioritizedTags = [],
		maxTags = 5,
	}: {
		/** Tells this card's tooltip from another card's. */
		readonly key: string
		readonly intl: VIntlFormatters
		readonly tags: ReadonlyArray<string>
		readonly extraTags?: ReadonlyArray<string>
		readonly excludeLoaders?: boolean
		readonly deprioritizedTags?: ReadonlyArray<string>
		readonly maxTags?: number
	},
) => {
	const sorted = sortTagsForDisplay([...new Set(tags)])
	const shown = sorted
		.filter(
			(tag) =>
				!deprioritizedTags.includes(tag) &&
				(!excludeLoaders || getTagMessage(tag, 'loader') === undefined),
		)
		.slice(0, maxTags)
	const overflow = [
		...new Set([
			...tags.filter((tag) => !shown.includes(tag)),
			...sortTagsForDisplay([...new Set(extraTags)]).filter((tag) => !shown.includes(tag)),
		]),
	]
	return h.div.class('contents').children(
		shown.map((tag) => TagTagItem(h, { intl, tag, hideNonLoaderIcon: true }).key(`tag:${tag}`)),
		overflow.length > 0 &&
			Tooltip(h, {
				key: `tags:${key}`,
				text: overflow.map((tag) => FormattedTag({ intl, tag })).join(', '),
				content: h.div
					.class('flex max-w-[20rem] flex-wrap gap-1')
					.children(
						overflow.map((tag) =>
							TagTagItem(h, { intl, tag, hideNonLoaderIcon: true }).key(`overflow:${tag}`),
						),
					),
				side: 'bottom',
				class: '!rounded-2xl !p-2',
				trigger: h.a
					.class('inline-flex shrink-0 smart-clickable:allow-pointer-events')
					.attr('tabindex', '0')
					.children(TagItem(h).children(`+${overflow.length}`)),
			}),
	)
}
