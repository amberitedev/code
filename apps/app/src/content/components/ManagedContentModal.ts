import { Where } from '@amberite/client-runtime/instances'
import {
	LinkedModpackContent,
	type ManagedContentItem,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { JoinPreview, NotInstalledContent } from '@amberite/client-runtime/queries/sharing'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { TypeTabs } from '@amberite/ui/components/base/TypeTabs'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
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

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	SelectedType: { type: ContentType },
	Hid: {},
})

const ManagedContentModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const COLUMNS = 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-4 px-6'

const Source = Schema.TaggedUnion({
	/** The modpack this instance follows. */
	Modpack: { where: Where, instanceId: Schema.String },
	/** A share or modpack that is not installed here. */
	NotInstalled: {
		versionIds: JoinPreview.fields.contentVersionIds,
		externalFiles: JoinPreview.fields.externalFiles,
	},
})

/** The files a modpack or a share brings, by type. The parent sets `open` false on `Closed`. */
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
		modpack: {
			query: LinkedModpackContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'Modpack'
					? { where: source.where, instanceId: source.instanceId }
					: undefined,
		},
		notInstalled: {
			query: NotInstalledContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'NotInstalled'
					? { versionIds: source.versionIds, externalFiles: source.externalFiles }
					: undefined,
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
			const content: AsyncResult.AsyncResult<
				ReadonlyArray<ManagedContentItem>,
				unknown
			> = source._tag === 'Modpack' ? queries.modpack : queries.notInstalled
			const search =
				source._tag === 'NotInstalled'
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
			}: ManagedContentItem): SummarizedContent => ({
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
			const all = AsyncResult.isSuccess(content)
				? content.value
						.map((item) => ({ id: item.id, content: summarize(item) }))
						.toSorted((a, b) => a.content.title.localeCompare(b.content.title))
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
						AsyncResult.isFailure(content)
							? centered.key('failed').children(causeMessage(content.cause))
							: AsyncResult.isInitial(content)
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
	.pipe(Component.provide(Layer.mergeAll(LinkedModpackContent.layer, NotInstalledContent.layer)))
