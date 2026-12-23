import type { Html } from 'effect/ui/html'

import type { VIntlFormatters } from '../../../composables/i18n.ts'
import { getTagMessage, sortTagsForDisplay } from '../../../utils/tag-messages.ts'
import { TagItem } from '../../base/TagItem.ts'
import { TagTagItem } from '../../base/TagTagItem.ts'

/** The first `maxTags` of a card's tags in display order, then "+N" for the rest. */
export const ProjectCardTags = <M>(
	h: Html.H<M>,
	{
		intl,
		tags,
		extraTags = [],
		excludeLoaders = false,
		deprioritizedTags = [],
		maxTags = 5,
	}: {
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
			TagItem(h)
				.key('overflow')
				.class('smart-clickable:allow-pointer-events')
				.children(`+${overflow.length}`),
	)
}
