import type { Html } from 'effect/ui/html'

import { useFormatBytes } from '../../composables/format-bytes.ts'
import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'

const messages = defineMessages({
	storageTitle: {
		id: 'instance.shared-instance.publish-review.storage-title',
		defaultMessage: 'Storage allowance',
	},
	storageUsage: {
		id: 'instance.shared-instance.publish-review.storage-usage',
		defaultMessage: '{used} of {limit}',
	},
	storageOverLimit: {
		id: 'instance.shared-instance.publish-review.storage-over-limit',
		defaultMessage: '{size} over the limit. Deselect some files to push this update.',
	},
})

/** How many bytes a push would carry of the most one can, in red past that. */
export const SharedFilesStorageMeter = <M>(
	h: Html.H<M>,
	{
		intl,
		used,
		limit,
	}: { readonly intl: VIntlFormatters; readonly used: number; readonly limit: number },
) => {
	const t = intl.formatMessage
	const formatBytes = useFormatBytes(intl)
	const over = used > limit
	const scale = Math.max(used, limit)
	const limitPercent = (limit / scale) * 100
	return h.div.class('flex flex-col gap-2').children(
		h.div.class('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1').children(
			h.span.class('font-semibold text-contrast').children(t(messages.storageTitle)),
			h.span
				.class('font-semibold tabular-nums', over ? 'text-red' : 'text-contrast')
				.attr('aria-live', 'polite')
				.children(
					t(messages.storageUsage, { used: formatBytes(used, 1), limit: formatBytes(limit, 0) }),
				),
		),
		h.div
			.class('relative h-3.5 overflow-hidden rounded-full bg-surface-4')
			.attrs({
				role: 'meter',
				'aria-label': t(messages.storageTitle),
				'aria-valuenow': String(used),
				'aria-valuemin': '0',
				'aria-valuemax': String(limit),
			})
			.children(
				h.div
					.class(
						'absolute inset-y-0 left-0 bg-brand bg-linear-to-b from-white/10 to-black/10 motion-safe:transition-[width] motion-safe:duration-300',
					)
					.style({ width: `${(Math.min(used, limit) / scale) * 100}%` }),
				over &&
					h.div
						.class(
							'absolute inset-y-0 right-0 bg-red bg-linear-to-b from-white/10 to-black/10 motion-safe:transition-[left] motion-safe:duration-300',
						)
						.style({ left: `calc(${limitPercent}% + 2px)` }),
				over &&
					h.div
						.class('absolute inset-y-0 w-0 border-0 border-l-2 border-dotted border-contrast')
						.style({ left: `${limitPercent}%` })
						.attr('aria-hidden', 'true'),
			),
		over &&
			h.p
				.class('m-0 text-sm text-red')
				.children(t(messages.storageOverLimit, { size: formatBytes(used - limit, 1) })),
	)
}
