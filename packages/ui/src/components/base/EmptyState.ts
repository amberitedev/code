import './EmptyState.css'

import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import CloudAlertIcon from '@modrinth/assets/icons/cloud-alert.svg?view'
import FileQuestionMarkIcon from '@modrinth/assets/icons/file-question-mark.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import ImageOffIcon from '@modrinth/assets/icons/image-off.svg?view'
import RouteOffIcon from '@modrinth/assets/icons/route-off.svg?view'
import SearchXIcon from '@modrinth/assets/icons/search-x.svg?view'
import UnplugIcon from '@modrinth/assets/icons/unplug.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

const ICONS = {
	empty: BoxesIcon,
	'empty-inbox': FolderOpenIcon,
	error: CloudAlertIcon,
	'no-connection': UnplugIcon,
	'no-documents': FileQuestionMarkIcon,
	'no-gps': RouteOffIcon,
	'no-images': ImageOffIcon,
	'no-search-result': SearchXIcon,
}

export type EmptyStateType = keyof typeof ICONS

type Slot<M, R> = View.Content<M, R> | string

/**
 * A centered icon, heading, description and actions over a faint dot pattern, for a list with
 * nothing in it. Give an `icon` that fits the page, or a `type` for a common case. `illustration`
 * draws something else in its place.
 */
export const EmptyState = <M, R = never>(
	h: Html.H<M>,
	{
		type,
		icon = type && ICONS[type],
		illustration,
		heading,
		description,
		actions,
		hidePattern = false,
	}: {
		readonly type?: EmptyStateType
		readonly icon?: Icon | undefined
		readonly illustration?: Slot<M, R> | undefined
		readonly heading?: Slot<M, R> | undefined
		readonly description?: Slot<M, R> | undefined
		readonly actions?: View.Children<M, R> | undefined
		/** No dots and less room around it, for one inside a card or a small panel. */
		readonly hidePattern?: boolean
	},
) =>
	h.div
		.class(
			'relative mx-auto flex w-full max-w-[448px] flex-col items-center overflow-hidden px-4 text-center',
			hidePattern ? 'py-16' : 'pt-[160px] pb-[63px]',
		)
		.children(
			!hidePattern &&
				h.div
					.attr('aria-hidden', 'true')
					.class(
						'empty-state-dots pointer-events-none absolute top-[-31px] left-1/2 h-[478px] w-[415px] -translate-x-1/2',
					),
			illustration !== undefined
				? h.div.class('relative').children(illustration)
				: icon?.(h)
						.class('relative size-[72px] stroke-[1.5px] text-primary')
						.attr('aria-hidden', 'true'),
			h.div
				.class(
					'relative flex flex-col items-center gap-2',
					illustration === undefined && icon !== undefined && 'mt-6',
				)
				.children(
					heading !== undefined &&
						h.h2.class('m-0 text-2xl leading-8 font-semibold text-contrast').children(heading),
					description !== undefined &&
						h.p.class('m-0 text-base leading-6 text-balance text-primary').children(description),
				),
			actions &&
				h.div.class('relative mt-6 flex flex-wrap justify-center gap-2').children(...actions),
		)
