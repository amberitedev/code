import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as DateTime from 'effect/DateTime'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { useFormatBytes } from '../../composables/format-bytes.ts'
import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { useCompactNumber, useFormatNumber } from '../../composables/format-number.ts'
import { useRelativeTime } from '../../composables/how-ago.ts'
import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import {
	commonMessages,
	fileTypeMessages,
	projectCompatibilityMessages,
	type VersionFileType,
} from '../../utils/common-messages.ts'
import { AutoLink } from '../base/AutoLink.ts'
import { Avatar } from '../base/Avatar.ts'
import { Input } from '../base/inputs/Input.ts'
import { Table } from '../base/Table.ts'
import { TagItem } from '../base/TagItem.ts'
import { TagTagItem } from '../base/TagTagItem.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { environmentTagsOf } from '../project/ProjectSidebar.ts'

const messages = defineMessages({
	compatibility: { id: 'version.section.compatibility', defaultMessage: 'Compatibility' },
	required: { id: 'version.section.required-content', defaultMessage: 'Required content' },
	optionalDeps: {
		id: 'version.section.optional-dependencies',
		defaultMessage: 'Optional dependencies',
	},
	knownIncompatibilities: {
		id: 'version.section.known-incompatibilities',
		defaultMessage: 'Known incompatibilities',
	},
	content: { id: 'version.section.content', defaultMessage: 'Content' },
	includedContent: { id: 'version.section.included-content', defaultMessage: 'Included content' },
	noModpackLoader: {
		id: 'version.section.no-modpack-mod-loader',
		defaultMessage: 'No mod loader',
	},
	changes: { id: 'version.section.changes', defaultMessage: 'Changes' },
	noChanges: { id: 'version.section.no-changes', defaultMessage: 'No changelog was provided.' },
	supplementaryResources: {
		id: 'version.section.supplementary-resources',
		defaultMessage: 'Supplementary resources',
	},
	searchContent: {
		id: 'version.section.content.search-placeholder',
		defaultMessage: 'Search content...',
	},
	contentName: { id: 'version.content.name', defaultMessage: 'Name' },
	contentVersion: { id: 'version.content.version', defaultMessage: 'Version' },
	fileColumn: { id: 'version.supplementary-resources.file', defaultMessage: 'File' },
	typeColumn: { id: 'version.supplementary-resources.type', defaultMessage: 'Type' },
	sizeColumn: { id: 'version.supplementary-resources.size', defaultMessage: 'Size' },
	anyVersion: { id: 'version.section.dependencies.any-version', defaultMessage: 'Any version' },
	anyCompatibleVersion: {
		id: 'version.section.dependencies.any-compatible-version',
		defaultMessage: 'Any compatible version',
	},
	unavailableVersion: {
		id: 'version.section.dependencies.unavailable-version',
		defaultMessage: 'Unavailable version',
	},
	unavailableVersionDescription: {
		id: 'version.section.dependencies.unavailable-version.description',
		defaultMessage: 'This version may have been deleted or is being reviewed by moderators.',
	},
	unavailableRequiredVersionDescription: {
		id: 'version.section.dependencies.unavailable-version.description.required',
		defaultMessage:
			'The required version may have been deleted or is being reviewed by moderators.',
	},
	uploadedBy: { id: 'version.uploaded-by', defaultMessage: 'Uploaded by' },
})

/** A dependency of a version, with the project and version it names once those have loaded. */
export type DependencyContext = {
	readonly dependency: {
		readonly dependencyType: string
		readonly projectId?: string | null | undefined
		readonly versionId?: string | null | undefined
		readonly fileName?: string | null | undefined
		readonly attribution?:
			| {
					readonly flameProject?:
						| { readonly iconUrl?: string | null | undefined }
						| null
						| undefined
					readonly resolution?: { readonly linkToWork?: string | undefined } | null | undefined
			  }
			| null
			| undefined
	}
	readonly project?:
		| {
				readonly id: string
				readonly title: string
				readonly iconUrl?: string | null | undefined
		  }
		| undefined
	readonly version?:
		| { readonly id: string; readonly projectId: string; readonly versionNumber: string }
		| undefined
}

type File = {
	readonly url: string
	readonly filename: string
	readonly primary: boolean
	readonly size: number
	readonly fileType?: string | null | undefined
}

const channelColors = {
	release: {
		message: commonMessages.release,
		bg: 'var(--color-brand-highlight)',
		fg: 'var(--color-brand)',
	},
	beta: { message: commonMessages.beta, bg: 'var(--color-blue-bg)', fg: 'var(--color-blue)' },
	alpha: { message: commonMessages.alpha, bg: 'var(--color-red-bg)', fg: 'var(--color-red)' },
}

const dot = <M>(h: Html.H<M>) => h.span.class('size-1.5 rounded-full bg-surface-5')

/**
 * A version's own page: what it is, who uploaded it, where it runs, what it needs, its changelog,
 * what it includes and its other files. The page above sends installs through `headerActions`.
 */
export const VersionPage = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		version,
		gameVersions,
		environment,
		mrpackLoaders,
		dependencies,
		enrichmentLoading,
		author,
		authorLink,
		authorLoading,
		changelogHtml,
		contentSearch,
		onContentSearch,
		dependencyLink,
		headerActions,
		supplementaryActions,
	}: {
		readonly intl: VIntl
		readonly version: {
			readonly versionNumber: string
			readonly name: string
			readonly versionType: string
			readonly datePublished: DateTime.Utc
			readonly downloads: number
			readonly loaders: ReadonlyArray<string>
			readonly files: ReadonlyArray<File>
		}
		/** The version's game versions as they read, grouped. */
		readonly gameVersions: ReadonlyArray<string>
		readonly environment: string | null | undefined
		readonly mrpackLoaders: ReadonlyArray<string> | null | undefined
		readonly dependencies: ReadonlyArray<DependencyContext>
		readonly enrichmentLoading: boolean
		readonly author:
			| { readonly username: string; readonly avatarUrl?: string | null | undefined }
			| undefined
		readonly authorLink: string | undefined
		readonly authorLoading: boolean
		/** The changelog already rendered, or '' for none. */
		readonly changelogHtml: View.Content<M, R> | null
		readonly contentSearch: string
		readonly onContentSearch: (value: string) => M
		readonly dependencyLink: (context: DependencyContext) => string | undefined
		readonly headerActions: View.Children<M, R>
		readonly supplementaryActions: (file: File) => View.Children<M, R>
	},
) => {
	const relative = useRelativeTime(intl)
	const full = useFormatDateTime(intl, { timeStyle: 'short', dateStyle: 'long' })
	const formatBytes = useFormatBytes(intl)
	const formatNumber = useFormatNumber(intl)
	const compact = useCompactNumber(intl).formatCompactNumber
	const published = DateTime.toDateUtc(version.datePublished)
	const downloads = compact(version.downloads)
	const isModpack = version.loaders.includes('mrpack')
	const platforms = isModpack ? mrpackLoaders : version.loaders
	const noModpackLoader =
		(isModpack && mrpackLoaders?.length === 1 && mrpackLoaders[0] === 'minecraft') ||
		mrpackLoaders?.length === 0
	const primaryFile = version.files.find((file) => file.primary) ?? version.files[0]
	const channel = channelColors[version.versionType as keyof typeof channelColors]
	const ofType = (type: string) =>
		dependencies.filter((context) => context.dependency.dependencyType === type)
	const required = ofType('required')
	const optional = ofType('optional')
	const incompatible = ofType('incompatible')
	const embedded = ofType('embedded')
	const supplementary = version.files
		.filter((file) => file.primary === false && file !== primaryFile)
		.map((file) => ({ file }))
	const card = 'md:bg-surface-3 md:border md:border-solid md:border-surface-4 md:p-4 md:rounded-2xl'
	const sectionTitle = (text: string) =>
		h.h3.class('mb-2 mt-0 text-lg font-semibold').children(text)
	const keyOf = (context: DependencyContext) =>
		context.dependency.versionId ??
		context.dependency.projectId ??
		context.dependency.fileName ??
		''

	const dependencyItem = (context: DependencyContext, kind: string) => {
		const link = dependencyLink(context)
		const versionless = !context.dependency.versionId
		return h.div
			.key(`${kind}-dep-${keyOf(context)}`)
			.class(
				'flex items-center gap-3 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4',
			)
			.children(
				AutoLink(h, { to: link })
					.attr('tabindex', '-1')
					.class('group flex items-center gap-3')
					.children(
						Avatar(h, {
							key: `${kind}-dep-icon-${keyOf(context)}`,
							props: {
								src: context.project?.iconUrl ?? null,
								alt: '',
								size: '48px',
								noShadow: true,
							},
						}),
						h.div.class('flex flex-col gap-1').children(
							h.span
								.class('font-medium text-contrast', link !== undefined && 'group-hover:underline')
								.children(context.project?.title ?? context.dependency.fileName ?? ''),
							h.span.class('flex items-center gap-1 text-secondary').children(
								versionless
									? intl.formatMessage(
											context.dependency.dependencyType === 'incompatible'
												? messages.anyVersion
												: messages.anyCompatibleVersion,
										)
									: context.version !== undefined
										? context.version.versionNumber
										: [
												intl.formatMessage(messages.unavailableVersion),
												Tooltip(h, {
													key: `${kind}-dep-info-${keyOf(context)}`,
													text: intl.formatMessage(
														context.dependency.dependencyType === 'required'
															? messages.unavailableRequiredVersionDescription
															: messages.unavailableVersionDescription,
													),
													trigger: h.button
														.attr('type', 'button')
														.class(
															'm-0 flex cursor-default border-0 bg-transparent p-0 text-inherit',
														)
														.children(InfoIcon(h).class('shrink-0')),
												}),
											],
							),
						),
					),
			)
	}

	const dependencySection = (
		id: string,
		title: string,
		list: ReadonlyArray<DependencyContext>,
		kind: string,
	) =>
		list.length > 0 &&
		h.section
			.key(id)
			.attr('id', id)
			.children(
				sectionTitle(title),
				h.div.class('grid gap-4 md:grid-cols-2').children(list.map((c) => dependencyItem(c, kind))),
			)

	type Included = {
		readonly id: string
		readonly iconUrl?: string | null | undefined
		readonly name?: string | null | undefined
		readonly version?: string | undefined
		readonly link?: string | undefined
		readonly hasProject: boolean
		readonly loading: boolean
	}
	const included: ReadonlyArray<Included> =
		enrichmentLoading &&
		embedded.some((context) => context.dependency.projectId && !context.project)
			? embedded.map((context) => ({ id: keyOf(context), hasProject: false, loading: true }))
			: embedded
					.map((context) => ({
						id: keyOf(context),
						iconUrl: context.project
							? context.project.iconUrl
							: context.dependency.attribution?.flameProject?.iconUrl,
						name: context.project ? context.project.title : context.dependency.fileName,
						version: context.version?.versionNumber,
						link: context.project
							? dependencyLink(context)
							: context.dependency.attribution?.resolution?.linkToWork,
						hasProject: context.project !== undefined,
						loading: false,
					}))
					.sort((a, b) => {
						const priority = (row: Included) => (row.hasProject ? 0 : row.link ? 1 : 2)
						const difference = priority(a) - priority(b)
						if (difference !== 0) return difference
						const sortName = (name: string | null | undefined) =>
							(name ?? '').replace(/[^a-zA-Z0-9]/g, '')
						return sortName(a.name).localeCompare(sortName(b.name))
					})
	const loadingIncluded = included.some((row) => row.loading)
	const showVersionColumn = loadingIncluded
		? embedded.some((context) => context.dependency.versionId)
		: included.some((row) => row.version)
	const skeleton = (className: string) => h.div.class('animate-pulse bg-surface-3', className)

	return h.div.class('flex flex-col gap-4').children(
		h.div.class('flex flex-wrap items-center justify-between gap-4').children(
			h.div.class('flex flex-col gap-1.5').children(
				h.div
					.class('flex flex-wrap items-center gap-2')
					.children(
						h.h2.class('m-0 font-semibold leading-tight').children(version.versionNumber),
						h.div.children(
							channel !== undefined &&
								TagItem(h)
									.class('py-1.5')
									.style({ '--_bg-color': channel.bg, '--_color': channel.fg })
									.children(intl.formatMessage(channel.message)),
						),
					),
				h.div.class('flex flex-col items-center gap-2 sm:flex-row').children(
					h.span.children(version.name),
					dot(h).class('hidden sm:block'),
					h.span.class('flex items-center gap-2').children(
						Tooltip(h, {
							key: 'published',
							text: full(published),
							trigger: h.button
								.attr('type', 'button')
								.class('m-0 cursor-default border-0 bg-transparent p-0 font-[inherit] text-inherit')
								.children(relative(published)),
						}),
						dot(h),
						Tooltip(h, {
							key: 'downloads',
							text:
								downloads !== formatNumber(version.downloads)
									? capitalize(
											intl.formatMessage(commonMessages.projectDownloads, {
												count: version.downloads,
											}),
										)
									: undefined,
							trigger: h.button
								.attr('type', 'button')
								.class(
									'm-0 flex cursor-default items-center gap-1 border-0 bg-transparent p-0 font-[inherit] text-inherit',
								)
								.children(DownloadIcon(h).class('size-5'), ` ${downloads}`),
						}),
					),
				),
				((author !== undefined && authorLink !== undefined) || authorLoading) &&
					h.div.class('flex items-center gap-1 text-secondary').children(
						intl.formatMessage(messages.uploadedBy),
						author !== undefined && authorLink !== undefined
							? AutoLink(h, { to: authorLink })
									.class('flex items-center gap-1 hover:underline')
									.children(
										Avatar(h, {
											key: 'author',
											props: { src: author.avatarUrl ?? null, size: '1.5rem', circle: true },
										}),
										author.username,
									)
							: h.div.class('flex h-6 w-32 animate-pulse rounded-md bg-surface-3'),
					),
			),
			h.div.class('flex flex-wrap items-center gap-2').children(headerActions),
		),
		h.hr.class('m-0 h-[1px] w-full border-none bg-surface-4'),
		h.section.attr('id', 'compatibility').children(
			sectionTitle(intl.formatMessage(messages.compatibility)),
			h.div
				.class(
					'grid gap-3 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 md:gap-4 md:border-0 md:bg-transparent md:p-0',
					environment ? 'md:grid-cols-3' : 'md:grid-cols-2',
				)
				.children(
					h.div
						.key('game')
						.class(card)
						.children(
							intl.formatMessage(projectCompatibilityMessages.minecraftJava),
							h.div
								.class('mt-2 flex flex-wrap gap-1')
								.children(
									gameVersions.map((label) => TagItem(h).key(`game-${label}`).children(label)),
								),
						),
					h.div
						.key('platforms')
						.class(card)
						.children(
							intl.formatMessage(projectCompatibilityMessages.platformsPlural, {
								count: platforms?.length ?? 0,
							}),
							h.div
								.class('mt-2 flex flex-wrap gap-1')
								.children(
									isModpack && noModpackLoader
										? TagItem(h)
												.class('border !border-solid border-surface-5 hover:no-underline')
												.children(intl.formatMessage(messages.noModpackLoader))
										: (platforms ?? []).map((platform) =>
												TagTagItem(h, { intl, tag: platform }).key(`platform-${platform}`),
											),
								),
						),
					environment
						? h.div
								.key('environment')
								.class(card)
								.children(
									intl.formatMessage(projectCompatibilityMessages.environments),
									h.div
										.class('mt-2 flex flex-wrap gap-1')
										.children(
											environmentTagsOf(environment).map((tag) =>
												TagItem(h)
													.key(`environment-${tag.message.id}`)
													.children(tag.icon(h), intl.formatMessage(tag.message)),
											),
										),
								)
						: false,
				),
		),
		dependencySection('dependencies', intl.formatMessage(messages.required), required, 'required'),
		h.section
			.attr('id', 'changes')
			.children(
				sectionTitle(intl.formatMessage(messages.changes)),
				h.div
					.class('rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4')
					.children(
						changelogHtml ??
							h.div.class('text-secondary').children(intl.formatMessage(messages.noChanges)),
					),
			),
		dependencySection(
			'optional-dependencies',
			intl.formatMessage(messages.optionalDeps),
			optional,
			'optional',
		),
		dependencySection(
			'known-incompatibilities',
			intl.formatMessage(messages.knownIncompatibilities),
			incompatible,
			'incompatible',
		),
		embedded.length > 0 &&
			h.section
				.key('content')
				.attr('id', 'content')
				.children(
					sectionTitle(intl.formatMessage(isModpack ? messages.content : messages.includedContent)),
					Table(h, {
						columns: [
							{ key: 'icon', width: '3.75rem' },
							{ key: 'name', label: intl.formatMessage(messages.contentName) },
							...(showVersionColumn
								? [{ key: 'version', label: intl.formatMessage(messages.contentVersion) }]
								: []),
						],
						data: included,
						rowKey: 'id',
						header: [
							Input(h, {
								key: 'content-search',
								value: contentSearch,
								icon: SearchIcon,
								placeholder: intl.formatMessage(messages.searchContent),
								disabled: loadingIncluded,
								clearable: true,
								wrapperClass: 'w-full sm:w-64',
								onInput: (value) => onContentSearch(String(value ?? '')),
								onClear: onContentSearch(''),
							}),
						],
						cells: {
							icon: ({ row }) => [
								row.loading
									? skeleton('size-[2rem] shrink-0 rounded-[16%]')
									: AutoLink(h, { to: row.link })
											.attr('tabindex', '-1')
											.class('flex')
											.attr('target', '_blank')
											.children(
												row.hasProject || row.iconUrl
													? Avatar(h, {
															key: `included-icon-${row.id}`,
															props: { src: row.iconUrl ?? null, alt: '', size: '2rem' },
														})
													: h.div
															.class('flex size-[2rem] items-center justify-center')
															.children(FileIcon(h).class('size-5 text-secondary')),
											),
							],
							name: ({ row }) => [
								row.loading
									? skeleton('h-4 max-w-[12rem] rounded-lg')
									: AutoLink(h, { to: row.link, linkClass: 'hover:underline hover:text-contrast' })
											.class('flex w-fit')
											.attr('target', '_blank')
											.children(
												row.name ?? '',
												row.link?.startsWith('http') === true &&
													ExternalIcon(h).class('ml-2 shrink-0'),
											),
							],
							version: ({ row }) => [
								row.loading
									? skeleton('h-4 w-16 rounded-lg')
									: AutoLink(h, {
											to: row.version ? row.link : undefined,
											linkClass: 'hover:underline hover:text-contrast',
										})
											.class('flex w-fit')
											.attr('tabindex', '-1')
											.attr('target', '_blank')
											.children(row.version ?? '-'),
							],
						},
					}),
				),
		supplementary.length > 0 &&
			h.section
				.key('supplementary')
				.attr('id', 'supplementary-resources')
				.children(
					sectionTitle(intl.formatMessage(messages.supplementaryResources)),
					Table(h, {
						columns: [
							{ key: 'file', label: intl.formatMessage(messages.fileColumn), width: '20rem' },
							{ key: 'type', label: intl.formatMessage(messages.typeColumn), width: '14rem' },
							{ key: 'size', label: intl.formatMessage(messages.sizeColumn), width: '5rem' },
							{ key: 'actions', label: '', width: '14rem' },
						],
						data: supplementary,
						rowKey: 'file',
						cells: {
							file: ({ row }) => [row.file.filename],
							type: ({ row }) => [
								intl.formatMessage(
									!row.file.fileType || row.file.fileType === 'unknown'
										? commonMessages.unknownLabel
										: (fileTypeMessages[row.file.fileType as VersionFileType] ??
												commonMessages.unknownLabel),
								),
							],
							size: ({ row }) => [formatBytes(row.file.size)],
							actions: ({ row }) => [
								h.div
									.class('flex items-center justify-end gap-2')
									.children(supplementaryActions(row.file)),
							],
						},
					}),
				),
	)
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
