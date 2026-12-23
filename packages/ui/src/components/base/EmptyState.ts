import './EmptyState.css'

import DoneIllustration from '@modrinth/assets/illustrations/done.svg?view'
import EmptyInboxIllustration from '@modrinth/assets/illustrations/empty-inbox.svg?view'
import EmptyIllustration from '@modrinth/assets/illustrations/empty.svg?view'
import ErrorIllustration from '@modrinth/assets/illustrations/error.svg?view'
import NoConnectionIllustration from '@modrinth/assets/illustrations/no-connection.svg?view'
import NoCreditCardIllustration from '@modrinth/assets/illustrations/no-credit-card.svg?view'
import NoDocumentsIllustration from '@modrinth/assets/illustrations/no-documents.svg?view'
import NoGPSIllustration from '@modrinth/assets/illustrations/no-gps.svg?view'
import NoImagesIllustration from '@modrinth/assets/illustrations/no-images.svg?view'
import NoItemsCartIllustration from '@modrinth/assets/illustrations/no-items-cart.svg?view'
import NoMessagesIllustration from '@modrinth/assets/illustrations/no-messages.svg?view'
import NoSearchResultIllustration from '@modrinth/assets/illustrations/no-search-result.svg?view'
import NoTasksIllustration from '@modrinth/assets/illustrations/no-tasks.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const ILLUSTRATIONS = {
	done: DoneIllustration,
	empty: EmptyIllustration,
	'empty-inbox': EmptyInboxIllustration,
	error: ErrorIllustration,
	'no-connection': NoConnectionIllustration,
	'no-credit-card': NoCreditCardIllustration,
	'no-documents': NoDocumentsIllustration,
	'no-gps': NoGPSIllustration,
	'no-images': NoImagesIllustration,
	'no-items-cart': NoItemsCartIllustration,
	'no-messages': NoMessagesIllustration,
	'no-search-result': NoSearchResultIllustration,
	'no-tasks': NoTasksIllustration,
}

export type EmptyStateType = keyof typeof ILLUSTRATIONS

type Slot<M, R> = View.Content<M, R> | string

/**
 * A centered illustration, heading, description and actions, for a list with nothing in it.
 * `illustration` replaces the one `type` picks, as the old `#illustration` slot did.
 */
export const EmptyState = <M, R = never>(
	h: Html.H<M>,
	{
		type,
		illustration,
		heading,
		description,
		actions,
	}: {
		readonly type?: EmptyStateType
		readonly illustration?: Slot<M, R> | undefined
		readonly heading?: Slot<M, R> | undefined
		readonly description?: Slot<M, R> | undefined
		readonly actions?: View.Children<M, R> | undefined
	},
) =>
	h.div
		.class('mx-auto flex max-w-full flex-col items-center p-6 text-center')
		.children(
			illustration ??
				(type &&
					ILLUSTRATIONS[type](h).class('empty-illustration', 'h-[200px]', 'w-auto', 'max-w-full')),
			h.div
				.class('flex flex-col items-center gap-1.5')
				.children(
					h.span.class('text-2xl font-semibold text-contrast').children(heading),
					description !== undefined && h.span.class('text-secondary').children(description),
				),
			actions && h.div.class('mt-8 flex gap-2').children(...actions),
		)
