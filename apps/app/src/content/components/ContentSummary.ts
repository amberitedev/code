import { Avatar } from '@amberite/ui/components/base/Avatar'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FileUrl } from '../../components/InstanceIcon.ts'
import { type ContentEntry, type ContentType, isOn } from '../content.ts'

const messages = defineMessages({
	uploaded: { id: 'content.card.uploaded-file', defaultMessage: 'Uploaded file' },
	externalFile: { id: 'content.card.external-file', defaultMessage: 'External file' },
	overrideFile: { id: 'content.card.override-file', defaultMessage: 'Override file' },
})

/** What a file Modrinth doesn't know is, for one a modpack brings: its override or a download from elsewhere. */
export type Provided = 'override' | 'external'

/** What a list of content shows of one file. The names link when they have somewhere to go. */
export interface SummarizedContent {
	readonly type: ContentType
	readonly title: string
	readonly iconUrl: string | null
	/** The file's own icon on this computer, for a file Modrinth doesn't know. */
	readonly iconPath: string | null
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
	readonly provided?: Provided | undefined
	readonly enabled: boolean
	/** A change is putting a new file in its place. */
	readonly installing?: boolean | undefined
	readonly versionNumber: string | undefined
	readonly versionHref?: string | undefined
	readonly fileName: string
}

export const summarize = (
	entry: ContentEntry,
	intl: VIntl,
	{ provided }: { readonly provided?: Provided | undefined } = {},
): SummarizedContent => {
	const { row, title, project, version, owner, type } = entry
	return {
		type,
		title,
		iconUrl: project?.iconUrl ?? null,
		iconPath: project === undefined ? (row.embedded_metadata?.icon_path ?? null) : null,
		tintBy: project?.id ?? row.file_name,
		owner,
		uploaded: project === undefined,
		provided,
		enabled: isOn(entry),
		versionNumber:
			version?.versionNumber ??
			row.embedded_metadata?.version ??
			intl.formatMessage(commonMessages.unknownLabel),
		fileName: row.file_name,
	}
}

const ICON = { size: '3rem', noShadow: true, class: '!rounded-[14px] !outline-white/10' } as const

/** A file's icon from its file on this computer. */
const FileIcon = Html.component({
	name: 'ContentFileIcon',
	props: Schema.Struct({ path: Schema.String, alt: Schema.String, tintBy: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: { url: { query: FileUrl, args: ({ props }) => ({ path: props.path }) } },
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) =>
			Avatar(h, {
				props: {
					...ICON,
					src: AsyncResult.isSuccess(h.queries.url) ? h.queries.url.value : null,
					alt: h.props.alt,
					tintBy: h.props.tintBy,
				},
			}),
	})
	.pipe(Component.provide(FileUrl.layer))

// An `a` either way, so a tooltip can hang on it. A link handles its own click, so a Ctrl-click
// opens it rather than selecting the row.
const linkOr = <M>(h: Html.H<M>, href: string | undefined) =>
	href === undefined
		? h.a
		: h.a
				.attr('href', href)
				.class('hover:underline')
				.on('click', () => undefined)

const dimmed = 'opacity-50 grayscale'

/**
 * A file's icon, name and who made it. `badges` follow the name, `below` the maker, on the same
 * line.
 */
export const ContentSummary = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		content,
		typeIcon = false,
		badges,
		below,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly content: SummarizedContent
		/** Shows the icon of its type before the name. */
		readonly typeIcon?: boolean | undefined
		readonly badges?: View.Children<M, R> | undefined
		readonly below?: View.Children<M, R> | undefined
	},
) => {
	const { type, title, owner, installing = false } = content
	const t = intl.formatMessage
	const typeLabel = t(getProjectTypeTitleMessage(type), { count: 1 })
	const icon =
		content.iconPath === null
			? Avatar(h, {
					key: `icon:${key}`,
					props: { ...ICON, src: content.iconUrl, alt: title, tintBy: content.tintBy },
				})
			: FileIcon(h, {
					key: `file-icon:${key}`,
					props: { path: content.iconPath, alt: title, tintBy: content.tintBy },
				})
	const uploadedLabel =
		content.provided === 'override'
			? messages.overrideFile
			: content.provided === 'external'
				? messages.externalFile
				: messages.uploaded
	return h.div
		.class(
			'flex min-w-0 items-center gap-3 transition-[filter,opacity] duration-200',
			!content.enabled && dimmed,
		)
		.children(
			HoverTip(h, {
				key: `installing:${key}`,
				text: installing ? t(commonMessages.installingLabel) : undefined,
				trigger: h.div
					.class('relative flex shrink-0 items-center')
					.children(
						icon,
						installing &&
							h.div
								.class(
									'absolute inset-0 flex items-center justify-center rounded-[14px] bg-black/20',
								)
								.children(SpinnerIcon(h).class('size-5 text-white').attr('aria-hidden', 'true')),
					),
			}),
			h.div.class('flex min-w-0 flex-col gap-0.5').children(
				h.div.class('flex min-w-0 items-center gap-1').children(
					typeIcon &&
						HoverTip(h, {
							key: `type:${key}`,
							text: typeLabel,
							trigger: h.span
								.class('flex shrink-0')
								.children(
									getProjectTypeIcon(type)(h)
										.class('mx-0.5 size-5 shrink-0 text-icon')
										.attr('aria-hidden', 'true'),
								),
						}),
					Tooltip(h, {
						key: `title:${key}`,
						text: title,
						truncated: true,
						trigger: linkOr(h, content.projectHref)
							.class('min-w-0 truncate font-semibold leading-6 text-contrast')
							.children(h.span.class('sr-only').children(`${typeLabel}: `), title),
					}),
					badges,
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
									.children(UploadIcon(h).class('mx-1 size-4 shrink-0'), t(uploadedLabel)),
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
					.class('inline-flex min-w-0 font-semibold leading-6 text-contrast')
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
	key: string,
	{ versionNumber, versionHref }: SummarizedContent,
) =>
	Tooltip(h, {
		key: `version:${key}`,
		text: versionNumber,
		truncated: true,
		trigger: linkOr(h, versionHref).class('block min-w-0 truncate').children(versionNumber),
	})
