import { Where } from '@amberite/client-runtime/instances'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import type { ContentItem } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { TypeTabs } from '@amberite/ui/components/base/TypeTabs'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { ActionFailed } from '../../playing/commands.ts'
import { AppRoute } from '../../routes.ts'
import { ContentType } from '../content.ts'
import { ContentSummary, ContentVersion, type SummarizedContent } from './ContentSummary.ts'

const messages = defineMessages({
	search: {
		id: 'instances.managed-content-modal.search-placeholder',
		defaultMessage: 'Search {count, number} {count, plural, one {project} other {projects}}',
	},
	loading: {
		id: 'instances.managed-content-modal.loading',
		defaultMessage: 'Loading content...',
	},
	emptyTitle: {
		id: 'instances.managed-content-modal.empty-title',
		defaultMessage: 'No content found',
	},
	emptyDescription: {
		id: 'instances.managed-content-modal.empty-description',
		defaultMessage: 'This source does not include any managed content.',
	},
	noResults: {
		id: 'instances.managed-content-modal.no-results',
		defaultMessage: 'No projects match your search.',
	},
})

/** Whose modpack it is: an instance's, or a version on Modrinth that no instance needs to have. */
const Source = Schema.TaggedUnion({
	Instance: { where: Where, instanceId: Schema.String },
	Version: { versionId: Schema.String },
})

/** What a modpack version on Modrinth names as its content. */
class VersionContent extends Query.Service<VersionContent>()('content/VersionContent', {
	args: { versionId: Schema.String },
	success: Schema.Array(
		Schema.Struct({
			type: ContentType,
			title: Schema.String,
			iconUrl: Schema.NullOr(Schema.String),
			projectId: Schema.NullOr(Schema.String),
			version: Schema.NullOr(Schema.Struct({ id: Schema.String, number: Schema.String })),
			fileName: Schema.String,
		}),
	),
	error: ActionFailed,
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ versionId }) =>
					Effect.gen(function* () {
						const { dependencies } = yield* modrinth.getVersion(versionId)
						return yield* Effect.forEach(
							dependencies,
							Effect.fnUntraced(function* ({ projectId, versionId, fileName }) {
								const [project, version] = yield* Effect.all(
									[
										projectId == null
											? Effect.succeed(null)
											: modrinth.getProject(projectId).pipe(Effect.orElseSucceed(() => null)),
										versionId == null
											? Effect.succeed(null)
											: modrinth.getVersion(versionId).pipe(Effect.orElseSucceed(() => null)),
									],
									{ concurrency: 'unbounded' },
								)
								const title = project?.title ?? fileName ?? 'Unknown'
								return {
									type: ContentType.literals.find((type) => type === project?.projectType) ?? 'mod',
									title,
									iconUrl: project?.iconUrl ?? null,
									projectId: project?.id ?? null,
									version: version && { id: version.id, number: version.versionNumber },
									fileName: version?.files[0]?.filename ?? fileName ?? title,
								}
							}),
							{ concurrency: 'unbounded' },
						)
					}).pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message }))),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	SelectedType: { type: ContentType },
	Hid: {},
})

const ManagedContentModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const COLUMNS = 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-4 px-6'

/** The files a modpack brings, by type. The parent sets `open` false on `Closed`. */
export const ManagedContentModal = Html.component({
	name: 'ManagedContentModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		source: Source,
		title: Schema.String,
		sourceName: Schema.String,
		sourceIconUrl: Schema.NullOr(Schema.String),
	}),
	model: Schema.Struct({ search: Schema.String, type: Schema.NullOr(ContentType) }),
	message: Message,
	events: ManagedContentModalEvents,
	reads: { intl: I18n },
	queries: {
		content: {
			query: LinkedModpackContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'Instance'
					? { where: source.where, instanceId: source.instanceId }
					: undefined,
		},
		version: {
			query: VersionContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'Version' ? { versionId: source.versionId } : undefined,
		},
	},
})
	.make({
		init: () => ({ search: '', type: null }),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			SelectedType: ($, { type }) => $.evolve({ type }),
			Hid: ($) => $.set({ search: '', type: null }).emit(ManagedContentModalEvents.Closed()),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const t = intl.formatMessage
			const { props, queries } = h
			const { source } = props
			const search =
				source._tag === 'Version'
					? {}
					: source.where._tag === 'Core'
						? { i: source.instanceId, core: source.where.coreId }
						: { i: source.instanceId }
			const summarize = ({
				project,
				version,
				owner,
				embedded_metadata: embedded,
				...item
			}: ContentItem): SummarizedContent => ({
				type: item.project_type === 'shaderpack' ? 'shader' : item.project_type,
				title: project?.title ?? embedded?.name ?? item.file_name,
				iconUrl: project?.icon_url ?? null,
				tintBy: project?.id ?? item.file_name,
				projectHref:
					project === null
						? undefined
						: AppRoute.Description.href({ params: { id: project.id }, search }),
				owner:
					owner === null
						? undefined
						: {
								name: owner.name,
								avatarUrl: owner.avatar_url,
								isUser: owner.type === 'user',
								href:
									owner.type === 'user'
										? AppRoute.User.href({ params: { user: owner.name } })
										: `https://modrinth.com/organization/${owner.id}`,
							},
				uploaded: project === null,
				enabled: item.enabled,
				versionNumber: version?.version_number,
				versionHref:
					project === null || version === null
						? undefined
						: AppRoute.Version.href({ params: { id: project.id, version: version.id }, search }),
				fileName: item.file_name,
			})
			const summarizeNamed = ({
				projectId,
				version,
				...item
			}: (typeof VersionContent.success.Type)[number]): SummarizedContent => ({
				...item,
				tintBy: projectId ?? item.fileName,
				projectHref:
					projectId === null ? undefined : AppRoute.Description.href({ params: { id: projectId } }),
				uploaded: false,
				enabled: true,
				versionNumber: version?.number,
				versionHref:
					projectId === null || version === null
						? undefined
						: AppRoute.Version.href({ params: { id: projectId, version: version.id } }),
			})
			const result: AsyncResult.AsyncResult<
				ReadonlyArray<{ readonly id: string; readonly content: SummarizedContent }>,
				unknown
			> = source._tag === 'Instance'
				? AsyncResult.map(queries.content, (items) =>
						items.map((item) => ({ id: item.id, content: summarize(item) })),
					)
				: AsyncResult.map(queries.version, (items) =>
						items.map((item, index) => ({ id: `${index}`, content: summarizeNamed(item) })),
					)
			const all = AsyncResult.isSuccess(result)
				? result.value.toSorted((a, b) => a.content.title.localeCompare(b.content.title))
				: []
			const types = ContentType.literals.filter((type) =>
				all.some(({ content }) => content.type === type),
			)
			const type = types.find((each) => each === model.type) ?? types[0]
			const ofType = all.filter(({ content }) => content.type === type)
			const query = model.search.trim().toLowerCase()
			const shown = ofType.filter(({ content }) =>
				[content.title, content.owner?.name ?? '', content.fileName].some((text) =>
					text.toLowerCase().includes(query),
				),
			)
			const centered = h.div.class(
				'flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-secondary',
			)
			return NewModal(h, {
				props: { open: props.open, width: '928px', maxWidth: '928px', noPadding: true },
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					title: h.div.class('flex items-center gap-3').children(
						Avatar(h, {
							key: 'source',
							props: {
								src: props.sourceIconUrl,
								alt: props.sourceName,
								size: '3rem',
								tintBy: props.sourceName,
							},
						}),
						h.span.class('text-2xl font-semibold text-contrast').children(props.title),
					),
					body: h.div.class('flex h-[min(600px,calc(100dvh-17rem))] flex-col').children(
						h.div
							.class(
								'flex shrink-0 flex-col gap-4 border-0 border-b border-solid border-surface-4 px-6 py-4',
							)
							.children(
								type !== undefined &&
									types.length > 1 &&
									TypeTabs(h, {
										key: 'types',
										intl,
										types,
										value: type,
										onSelect: (type) => Message.SelectedType({ type }),
										class: 'self-start !shadow-none',
									}),
								ListToolbar(h, {
									key: 'toolbar',
									intl,
									search: {
										value: model.search,
										onInput: (search) => Message.Searched({ search }),
										placeholder: t(messages.search, { count: ofType.length }),
									},
								}),
							),
						AsyncResult.isFailure(result)
							? centered.key('failed').children(causeMessage(result.cause))
							: AsyncResult.isInitial(result)
								? centered.key('loading').children(t(messages.loading))
								: all.length === 0
									? centered
											.key('empty')
											.children(
												h.span
													.class('text-xl font-semibold text-contrast')
													.children(t(messages.emptyTitle)),
												h.span.children(t(messages.emptyDescription)),
											)
									: shown.length === 0
										? centered.key('none').children(t(messages.noResults))
										: h.div
												.key('content')
												.attr('role', 'table')
												.class('min-h-0 flex-1 overflow-y-auto')
												.children(
													h.div
														.attr('role', 'row')
														.class(
															COLUMNS,
															'sticky top-0 z-10 h-12 bg-surface-3 font-semibold text-secondary',
														)
														.children(
															h.span
																.attr('role', 'columnheader')
																.children(t(commonMessages.projectLabel)),
															h.span
																.attr('role', 'columnheader')
																.children(t(commonMessages.versionLabel)),
														),
													shown.map(({ id, content }, index) =>
														h.div
															.key(id)
															.attr('role', 'row')
															.class(
																COLUMNS,
																'h-[74px] border-0 border-t border-solid border-surface-4',
																index % 2 === 1 ? 'bg-surface-1.5' : 'bg-surface-2',
															)
															.children(
																ContentSummary(h, { key: id, intl, content }),
																ContentVersion(h, content),
															),
													),
												),
						all.length > 0 &&
							h.div
								.class(
									'flex shrink-0 items-center gap-2 border-0 border-t border-solid border-surface-4 px-6 py-4',
								)
								.children(
									types.map((each, index) => {
										const count = all.filter(({ content }) => content.type === each).length
										return h.div
											.key(each)
											.class('flex items-center gap-2')
											.children(
												index > 0 && BulletDivider(h),
												h.div
													.class('flex items-center gap-1.5 font-medium text-primary')
													.children(
														getProjectTypeIcon(each)(h)
															.class('size-5 text-secondary')
															.attr('aria-hidden', 'true'),
														`${count} ${t(getProjectTypeTitleMessage(each), { count })}`,
													),
											)
									}),
								),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(LinkedModpackContent.layer, VersionContent.layer)))
