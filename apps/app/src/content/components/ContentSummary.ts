import { Avatar } from '@amberite/ui/components/base/Avatar'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { ContentEntry, ContentType } from '../content.ts'

const messages = defineMessages({
	uploaded: { id: 'content.card.uploaded-file', defaultMessage: 'Uploaded file' },
})

/** What a list of content shows of one file. The names link when they have somewhere to go. */
export interface SummarizedContent {
	readonly type: ContentType
	readonly title: string
	readonly iconUrl: string | null
	readonly tintBy: string
	readonly projectHref?: string | undefined
	readonly owner?:
		| {
				readonly name: string
				readonly avatarUrl: string | null
				readonly isUser: boolean
				readonly href?: string | undefined
		  }
		| undefined
	/** Modrinth doesn't know the file. */
	readonly uploaded: boolean
	readonly enabled: boolean
	readonly versionNumber: string | undefined
	readonly versionHref?: string | undefined
	readonly fileName: string
}

export const summarize = ({
	row,
	title,
	project,
	version,
	owner,
	type,
}: ContentEntry): SummarizedContent => ({
	type,
	title,
	iconUrl: project?.iconUrl ?? null,
	tintBy: project?.id ?? row.file_name,
	owner: owner && {
		name: owner.user.username,
		avatarUrl: owner.user.avatarUrl ?? null,
		isUser: true,
	},
	uploaded: project === undefined,
	enabled: row.enabled,
	versionNumber: version?.versionNumber,
	fileName: row.file_name,
})

// Handles its own click, so a Ctrl-click opens it rather than selecting the row.
const linkOr = <M>(h: Html.H<M>, href: string | undefined) =>
	href === undefined
		? h.span
		: h.a
				.attr('href', href)
				.class('hover:underline')
				.on('click', () => undefined)

const dimmed = 'opacity-50 grayscale'

/** A file's icon, name and who made it. `below` follows the maker, on the same line. */
export const ContentSummary = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		content,
		below,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly content: SummarizedContent
		readonly below?: View.Children<M, R> | undefined
	},
) => {
	const { type, title, owner } = content
	const typeLabel = intl.formatMessage(getProjectTypeTitleMessage(type), { count: 1 })
	return h.div
		.class(
			'flex min-w-0 items-center gap-3 transition-[filter,opacity] duration-200',
			!content.enabled && dimmed,
		)
		.children(
			Avatar(h, {
				key: `icon:${key}`,
				props: {
					src: content.iconUrl,
					alt: title,
					size: '3rem',
					tintBy: content.tintBy,
					noShadow: true,
					class: '!rounded-[14px] !outline-white/10',
				},
			}),
			h.div.class('flex min-w-0 flex-col gap-0.5').children(
				h.div.class('flex min-w-0 items-center gap-1').children(
					linkOr(h, content.projectHref)
						.class('inline-flex min-w-0 items-center gap-1 font-semibold leading-6 text-contrast')
						.children(
							getProjectTypeIcon(type)(h)
								.class('mx-0.5 size-5 shrink-0 text-icon')
								.attr('aria-hidden', 'true'),
							h.span.class('sr-only').children(`${typeLabel}: `),
							h.span.class('min-w-0 truncate').attr('title', title).children(title),
						),
				),
				h.div.class('flex min-w-0 items-center gap-1 text-sm leading-5 text-secondary').children(
					owner !== undefined
						? linkOr(h, owner.href)
								.class('flex min-w-0 items-center gap-1')
								.children(
									Avatar(h, {
										key: `owner:${key}`,
										props: {
											src: owner.avatarUrl,
											alt: owner.name,
											size: '1.5rem',
											circle: owner.isUser,
											noShadow: true,
										},
									}),
									h.span.class('truncate').attr('title', owner.name).children(owner.name),
								)
						: content.uploaded &&
								h.span
									.class('flex items-center gap-1')
									.children(
										UploadIcon(h).class('mx-1 size-4 shrink-0'),
										intl.formatMessage(messages.uploaded),
									),
					below,
				),
			),
		)
}

/** `text` in two halves that each shorten, so a long name keeps its end, such as its version. */
const middleCut = <M>(h: Html.H<M>, text: string) => {
	const middle = Math.ceil(text.length / 2)
	const half = (part: string) =>
		h.span.class('min-w-0 truncate').style({ whiteSpace: 'pre' }).children(part)
	return [half(text.slice(0, middle)), half(text.slice(middle)).class('max-w-[50%]')]
}

/** A file's version over its file name. */
export const ContentVersion = <M>(
	h: Html.H<M>,
	{ versionNumber, versionHref, fileName, enabled }: SummarizedContent,
) =>
	h.div
		.class(
			'flex min-w-0 flex-col gap-0.5 transition-[filter,opacity] duration-200',
			!enabled && dimmed,
		)
		.children(
			versionNumber !== undefined &&
				linkOr(h, versionHref)
					.class('inline-flex min-w-0 max-w-full self-start font-semibold leading-6 text-contrast')
					.attr('title', versionNumber)
					.children(middleCut(h, versionNumber)),
			h.span
				.class('flex min-w-0 leading-6 text-secondary')
				.attr('title', fileName)
				.children(middleCut(h, fileName)),
		)

/** The version on one line, for a list too narrow to give it a column. */
export const CompactVersion = <M>(
	h: Html.H<M>,
	{ versionNumber, versionHref }: SummarizedContent,
) =>
	linkOr(h, versionHref)
		.class('min-w-0 truncate')
		.attr('title', versionNumber)
		.children(versionNumber)
