import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { serversOnCores } from '@amberite/client-runtime/instanceList'
import { Where } from '@amberite/client-runtime/instances'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import {
	AccountShareStorage,
	ShareHistory as ShareHistoryQuery,
	WatchInstance,
} from '@amberite/client-runtime/queries/sharing'
import { CoreServers } from '@amberite/client-runtime/servers'
import type { SharedInstanceHistoryEntry } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { AvatarGroup } from '@amberite/ui/components/base/AvatarGroup'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { SegmentedBar } from '@amberite/ui/components/base/SegmentedBar'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { formatLoader } from '@amberite/ui/utils/tag-messages'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import FileCogIcon from '@modrinth/assets/icons/file-cog.svg?view'
import GameIcon from '@modrinth/assets/icons/game.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import { SecureRandom } from 'effect/crypto'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { coreCauseMessage } from '../../causeMessage.ts'
import {
	changedItems,
	changeOf,
	changeTitle,
	instanceHistory,
	playShareId,
	serverHistory,
} from '../history.ts'
import { countedShares } from '../storage.ts'

const messages = defineMessages({
	empty: { id: 'sharing.history.empty', defaultMessage: 'No versions' },
	failedHeading: { id: 'sharing.history.failed-heading', defaultMessage: 'Unable to load history' },
	shared: { id: 'sharing.history.shared', defaultMessage: 'Shared' },
	restore: { id: 'sharing.history.restore', defaultMessage: 'Restore' },
	restoreTitle: { id: 'sharing.history.restore-title', defaultMessage: 'Restore this version?' },
	restoreInstanceDescription: {
		id: 'sharing.history.restore-description.instance',
		defaultMessage: "Changes to this instance that aren't pushed are lost.",
	},
	restoreServerDescription: {
		id: 'sharing.history.restore-description.server',
		defaultMessage: "Changes to this server that aren't pushed are lost.",
	},
	delete: { id: 'sharing.history.delete', defaultMessage: 'Delete' },
	deleteTitle: { id: 'sharing.history.delete-title', defaultMessage: 'Delete this version?' },
	deleteDescription: {
		id: 'sharing.history.delete-description',
		defaultMessage: "This can't be undone.",
	},
	restoreFailed: {
		id: 'sharing.history.restore-failed',
		defaultMessage: 'Could not restore the version',
	},
	deleteFailed: {
		id: 'sharing.history.delete-failed',
		defaultMessage: 'Could not delete the version',
	},
	thisInstance: { id: 'sharing.history.storage.this', defaultMessage: 'This instance' },
	otherInstances: { id: 'sharing.history.storage.others', defaultMessage: 'Other instances' },
	storageUsed: { id: 'sharing.history.storage.used', defaultMessage: '{used} / {allowance}' },
})

const Change = Schema.TaggedUnion({
	Restore: { version: Schema.Number },
	Delete: { version: Schema.Number },
})

const Message = UiSchema.TaggedEnum({
	/** Null closes it. */
	Viewed: { version: Schema.NullOr(Schema.Number) },
	Asked: { change: Schema.NullOr(Change) },
	Confirmed: {},
	Done: {},
	Failed: { change: Change, reason: Schema.String },
})

/**
 * Restores a pushed version to the owner's instance, or deletes one, wherever the instance lives.
 * A restore starts an install, which shows its own progress.
 */
export class ChangeHistory extends Command.Service<ChangeHistory>()('sharing/ChangeHistory', {
	args: { where: Where, instanceId: Schema.String, change: Change },
	success: Message,
	invalidates: () => [AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const cores = yield* Cores
			const random = yield* SecureRandom.SecureRandom
			return ({ where, instanceId, change }) =>
				Effect.gen(function* () {
					const runId = yield* random.uuidV4()
					const local = Change.match(change, {
						Restore: ({ version }) =>
							engine.ApplyShare({ runId, instanceId, share: { _tag: 'Kept', version } }),
						Delete: ({ version }) => engine.DeleteSharedInstanceVersion({ instanceId, version }),
					})
					if (where._tag === 'Local') return yield* local
					const core = yield* cores.client(where.coreId)
					return yield* Change.match(change, {
						Restore: ({ version }) =>
							core.ApplyShare({ runId, instanceId, share: { _tag: 'Kept', version } }),
						Delete: ({ version }) => core.DeleteSharedInstanceVersion({ instanceId, version }),
					})
				}).pipe(
					Effect.scoped,
					Effect.catchTags({ RpcClientError: Effect.die }),
					Effect.match({
						onSuccess: () => Message.Done(),
						onFailure: (error) => Message.Failed({ change, reason: error.message }),
					}),
				)
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

/** The Cores to look on for a Play instance's server. */
const coresOf = (cores: AsyncResult.AsyncResult<typeof AccountCores.success.Type, unknown>) =>
	Option.getOrUndefined(AsyncResult.value(cores)) ?? []

/** Where the versions come from: null when there are none to show, undefined until it is known. */
const sourceOf = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	queries: {
		readonly instance: AsyncResult.AsyncResult<typeof WatchInstance.success.Type, unknown>
		readonly cores: AsyncResult.AsyncResult<typeof AccountCores.success.Type, unknown>
		readonly servers: Parameters<typeof serversOnCores>[1]
	},
) => {
	if (where._tag === 'Core') {
		const found = serversOnCores([{ id: where.coreId, name: where.name }], queries.servers).find(
			({ server }) => server.serverId === instanceId,
		)
		if (found) return serverHistory(found)
		return queries.servers.some(({ result }) => AsyncResult.isInitial(result)) ? undefined : null
	}
	if (AsyncResult.isInitial(queries.instance)) return undefined
	const instance = Option.getOrNull(AsyncResult.value(queries.instance))
	const cores = coresOf(queries.cores)
	const source = instanceHistory(instance, serversOnCores(cores, queries.servers))
	if (source !== null || playShareId(instance) === null) return source
	return AsyncResult.isInitial(queries.cores) ||
		queries.servers.some(({ result }) => AsyncResult.isInitial(result))
		? undefined
		: null
}

/**
 * The versions pushed to a share, newest first, as a timeline. Each opens to what it changed, to
 * restore or delete any but the latest, which everyone has. An instance's and a server's own are
 * changed here; what follows another shows that one's, to read only.
 */
export const ShareHistoryNoDeps = Html.component({
	name: 'ShareHistory',
	props: Schema.Struct({ where: Where, instanceId: Schema.String }),
	model: Schema.Struct({
		/** The version whose changes show. Kept after it closes, so its text holds while it fades. */
		viewing: Schema.NullOr(Schema.Number),
		viewingOpen: Schema.Boolean,
		asked: Schema.NullOr(Change),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instance: {
			query: WatchInstance,
			args: ({ props }) =>
				props.where._tag === 'Local' ? { instanceId: props.instanceId } : undefined,
		},
		cores: {
			query: AccountCores,
			args: ({ queries }) =>
				playShareId(Option.getOrNull(AsyncResult.value(queries.instance))) === null
					? undefined
					: {},
		},
		servers: {
			queryMany: CoreServers,
			args: ({ props, queries }) =>
				props.where._tag === 'Core'
					? [{ coreId: props.where.coreId }]
					: coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
		history: {
			query: ShareHistoryQuery,
			args: ({ props, queries }) => {
				const source = sourceOf(props, queries)
				return source ? { where: source.where, instanceId: source.instanceId } : undefined
			},
		},
		storage: {
			query: AccountShareStorage,
			args: ({ queries }) =>
				Option.getOrNull(AsyncResult.value(queries.instance))?.sharedInstance?.role === 'owner'
					? {}
					: undefined,
		},
		projects: {
			queryMany: GetProject,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.history)
					? [
							...new Set(
								queries.history.value.flatMap((entry) =>
									entry.diffs.flatMap((diff) => diff.projectId ?? []),
								),
							),
						]
							.sort()
							.map((id) => ({ id }))
					: [],
		},
	},
}).make({
	init: () => ({ viewing: null, viewingOpen: false, asked: null }),
	update: {
		Viewed: ($, { version }) =>
			version === null
				? $.evolve({ viewingOpen: false })
				: $.evolve({ viewing: version, viewingOpen: true }),
		Asked: ($, { change }) =>
			$.evolve({ asked: change, viewingOpen: change === null ? $.model.viewingOpen : false }),
		Confirmed: ($) =>
			$.model.asked === null
				? $.model
				: $.run(
						ChangeHistory.make({
							where: $.props.where,
							instanceId: $.props.instanceId,
							change: $.model.asked,
						}),
					),
		Done: ($) => $.model,
		Failed: ($, { change, reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(
							change._tag === 'Delete' ? messages.deleteFailed : messages.restoreFailed,
						),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const ago = useRelativeTime(h.reads.intl, { style: 'narrow' })
		const date = useFormatDateTime(h.reads.intl, { dateStyle: 'medium', timeStyle: 'short' })
		const formatBytes = useFormatBytes(h.reads.intl)
		const source = sourceOf(h.props, h.queries)
		const busy = h.isRunning(ChangeHistory) || source?.installing === true
		const asked = model.asked
		const icons = new Map(
			h.queries.projects.flatMap(({ result }) =>
				AsyncResult.isSuccess(result) ? [[result.value.id, result.value.iconUrl] as const] : [],
			),
		)
		const confirm = ConfirmModal(h, {
			key: 'confirm',
			props: {
				open: asked !== null,
				title: t(asked?._tag === 'Delete' ? messages.deleteTitle : messages.restoreTitle),
				description: t(
					asked?._tag === 'Delete'
						? messages.deleteDescription
						: h.props.where._tag === 'Local'
							? messages.restoreInstanceDescription
							: messages.restoreServerDescription,
				),
				proceedIcon: asked?._tag === 'Delete' ? TrashIcon : RotateCounterClockwiseIcon,
				proceedLabel: t(asked?._tag === 'Delete' ? messages.delete : messages.restore),
				danger: asked?._tag === 'Delete',
				markdown: false,
			},
			onEmit: {
				Proceed: () => Message.Confirmed(),
				Hide: () => Message.Asked({ change: null }),
				AfterHide: () => undefined,
			},
		})
		const empty = () => h.div.class('text-secondary').children(t(messages.empty))
		const storageBar = () => {
			const storage = Option.getOrUndefined(AsyncResult.value(h.queries.storage))
			const instance = Option.getOrNull(AsyncResult.value(h.queries.instance))
			if (storage === undefined || !source?.editable) return null
			const share = countedShares(storage).find((each) => each.id === instance?.sharedInstance?.id)
			if (share === undefined) return null
			const others = storage.used - share.used
			return h.div
				.key('storage')
				.class('flex items-center gap-4')
				.children(
					h.div.class('min-w-0 flex-1').children(
						SegmentedBar(h, {
							segments: [
								{
									id: 'this',
									label: t(messages.thisInstance),
									value: share.used,
									color: share.color,
									display: formatBytes(share.used, 1),
								},
								{
									id: 'others',
									label: t(messages.otherInstances),
									value: others,
									color: 'bg-gray',
									display: formatBytes(others, 1),
								},
							],
							max: storage.allowance,
						}),
					),
					h.span.class('shrink-0 font-semibold tabular-nums text-contrast').children(
						t(messages.storageUsed, {
							used: formatBytes(share.used, 1),
							allowance: formatBytes(storage.allowance, 0),
						}),
					),
				)
		}
		if (source === null) return empty()
		return AsyncResult.match(h.queries.history, {
			onInitial: () =>
				h.div.class('flex flex-col gap-4').children(storageBar(), h.div.class('h-64')),
			onFailure: ({ cause }) =>
				// A followed instance can be on another of the owner's computers.
				source?.editable === false &&
				Option.exists(Cause.findErrorOption(cause), (error) => error._tag === 'NotFound')
					? empty()
					: EmptyState(h, {
							type: 'no-connection',
							heading: t(messages.failedHeading),
							description: coreCauseMessage(cause),
						}),
			onSuccess: ({ value }) => {
				if (value.length === 0)
					return h.div.class('flex flex-col gap-4').children(storageBar(), empty())
				const rows = value.map((entry, index) => {
					// The version the share started with, drawn as the start of the line.
					const shared = entry.version === 1
					return {
						entry,
						/** The newest version: the last push, which everyone has. */
						current: index === 0,
						shared,
						title: shared ? t(messages.shared) : changeTitle(entry.diffs, entry.configFiles.length),
						items: changedItems(entry.diffs, icons),
					}
				})
				const viewing = rows.find(({ entry }) => entry.version === model.viewing)
				return h.div.class('flex flex-col gap-4').children(
					storageBar(),
					h.div.class('flex flex-col').children(
						rows.map((row, index) =>
							h.div
								.key(String(row.entry.version))
								.class('relative pb-2')
								.children(
									rows.length > 1 &&
										h.div
											.attr('aria-hidden', 'true')
											.class(
												'absolute left-[7px] w-0.5 bg-button-bg',
												index === 0 ? 'top-[calc(50%-4px)]' : 'top-0',
												index === rows.length - 1 ? 'bottom-[calc(50%+4px)]' : 'bottom-0',
											),
									h.button
										.attrs({ type: 'button', 'aria-label': row.title })
										.class(
											'version-row group relative flex w-full cursor-pointer items-center gap-4 border-none bg-transparent p-0 text-left text-primary',
										)
										.on('click', Message.Viewed({ version: row.entry.version }))
										.children(
											h.span
												.attr('aria-hidden', 'true')
												.class(
													'size-4 shrink-0 rounded-full transition-transform duration-150 group-hover:scale-125',
													row.current
														? 'bg-brand'
														: row.shared
															? 'bg-bg shadow-[inset_0_0_0_2px_var(--color-button-bg)] group-hover:shadow-[inset_0_0_0_2px_var(--color-secondary)]'
															: 'bg-button-bg group-hover:bg-secondary',
												),
											h.span
												.class(
													'flex min-h-20 min-w-0 flex-1 items-center gap-5 rounded-2xl px-5 py-3 [--avatar-group-bg:var(--surface-3)] group-hover:bg-button-bg group-hover:[--avatar-group-bg:var(--color-button-bg)]',
													row.shared && !row.current ? 'bg-transparent' : 'bg-bg-raised',
												)
												.children(
													h.span
														.class('flex min-w-0 flex-1 flex-col gap-1')
														.children(
															h.span
																.class('truncate font-semibold text-contrast')
																.children(row.title),
															versionMeta(
																h,
																`row-${row.entry.version}`,
																row.entry,
																h.reads.intl,
																false,
															).class('text-sm'),
														),
													h.span
														.class('flex w-2/5 shrink-0 self-stretch')
														.children(AvatarGroup(h, { items: row.items })),
													Tooltip(h, {
														key: `date-${row.entry.version}`,
														text: date(row.entry.created),
														trigger: h.a
															.class('w-16 shrink-0 text-right tabular-nums text-contrast')
															.children(ago(row.entry.created)),
													}),
												),
										),
								),
						),
					),
					NewModal(h, {
						key: 'version',
						props: {
							open: model.viewingOpen,
							maxWidth: '544px',
							width: '544px',
							noPadding: true,
							scrollable: true,
						},
						onEmit: {
							Hide: () => Message.Viewed({ version: null }),
							AfterHide: () => undefined,
						},
						slots: {
							title:
								viewing !== undefined &&
								h.span
									.class('flex min-w-0 flex-col gap-1')
									.children(
										h.span
											.class('text-lg font-bold leading-tight text-contrast')
											.children(viewing.title),
										h.span.class('text-sm text-secondary').children(ago(viewing.entry.created)),
									),
							body:
								viewing === undefined
									? h.div.class('h-24').attr('aria-hidden', 'true')
									: h.div.children(
											versionMeta(h, 'viewing', viewing.entry, h.reads.intl, true).class(
												'px-6 py-4',
											),
											(viewing.items.length > 0 || viewing.entry.configFiles.length > 0) &&
												h.div
													.class(
														'flex flex-col border-0 border-y border-solid border-surface-5 bg-surface-2 px-4 py-2',
													)
													.children(
														viewing.items.map((item) =>
															h.div
																.key(item.key)
																.class('flex h-12 items-center gap-3 px-2')
																.children(
																	Avatar(h, {
																		key: `item-${item.key}`,
																		props: {
																			src: item.src,
																			tintBy: item.name,
																			size: '2rem',
																			padTransparentCorners: true,
																			noShadow: true,
																			class: item.muted === true ? 'brightness-50 grayscale' : '',
																		},
																	}),
																	h.span
																		.class(
																			'min-w-0 flex-1 truncate font-semibold',
																			item.muted === true ? 'text-secondary' : 'text-contrast',
																		)
																		.children(item.name),
																	item.version !== null &&
																		h.span
																			.class('shrink-0 truncate text-sm text-secondary')
																			.children(item.version),
																),
														),
														viewing.entry.configFiles.map((path) =>
															h.div
																.key(path)
																.class('flex h-12 items-center gap-3 px-2')
																.children(
																	h.span
																		.class(
																			'flex size-8 shrink-0 items-center justify-center rounded-[calc(16/96*2rem)] bg-button-bg text-secondary',
																		)
																		.children(
																			FileCogIcon(h).class('size-5').attr('aria-hidden', 'true'),
																		),
																	h.span
																		.class('min-w-0 flex-1 truncate font-semibold text-contrast')
																		.children(path.slice(path.lastIndexOf('/') + 1)),
																	h.span
																		.class('min-w-0 shrink truncate text-sm text-secondary')
																		.children(path.slice(0, path.lastIndexOf('/') + 1)),
																),
														),
													),
										),
							actions:
								source?.editable === true &&
								viewing !== undefined &&
								!viewing.current &&
								h.div.class('flex justify-between gap-2').children(
									Button(h, { type: 'quiet', color: 'red', interaction: 'filled', disabled: busy })
										.on(
											'click',
											Message.Asked({
												change: { _tag: 'Delete', version: viewing.entry.version },
											}),
										)
										.children(TrashIcon(h).attr('aria-hidden', 'true'), t(messages.delete)),
									Button(h, { type: 'colored', color: 'brand', disabled: busy })
										.on(
											'click',
											Message.Asked({
												change: { _tag: 'Restore', version: viewing.entry.version },
											}),
										)
										.children(
											RotateCounterClockwiseIcon(h).attr('aria-hidden', 'true'),
											t(messages.restore),
										),
								),
						},
					}),
					source?.editable === true && confirm,
				)
			},
		})
	},
})

/**
 * What a version runs on and how much it holds. A game version or loader the version moved to is
 * bright; `arrows` also shows what it moved from.
 */
const versionMeta = <M>(
	h: Html.H<M>,
	key: string,
	entry: SharedInstanceHistoryEntry,
	intl: VIntl,
	arrows: boolean,
) => {
	const game = changeOf(entry.diffs, 'game_version_updated')
	const loader = changeOf(entry.diffs, 'loader_updated')
	const loaderName = formatLoader(intl.formatMessage, entry.loader)
	return h.span.class('flex items-center gap-5 whitespace-nowrap text-secondary').children(
		Tooltip(h, {
			key: `${key}-game`,
			text: 'Minecraft',
			trigger: h.a
				.class('flex items-center gap-1.5', game !== undefined && 'font-semibold text-contrast')
				.children(
					GameIcon(h).class('size-4').attr('aria-hidden', 'true'),
					arrows && game?.from != null ? `${game.from} → ` : '',
					entry.gameVersion,
				),
		}),
		Tooltip(h, {
			key: `${key}-loader`,
			text: `${loaderName} ${entry.loaderVersion}`,
			trigger: h.a
				.class('flex items-center gap-1.5', loader !== undefined && 'font-semibold text-contrast')
				.children(
					(getLoaderIcon(entry.loader) ?? BoxIcon)(h).class('size-4').attr('aria-hidden', 'true'),
					arrows && loader?.from != null ? `${loader.from} → ${loader.to ?? ''}` : loaderName,
				),
		}),
		Tooltip(h, {
			key: `${key}-content`,
			text: 'Content',
			trigger: h.a
				.class('flex items-center gap-1.5 tabular-nums')
				.children(
					BoxIcon(h).class('size-4').attr('aria-hidden', 'true'),
					String(entry.contentCount),
				),
		}),
	)
}

export const ShareHistory = ShareHistoryNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchInstance.layer,
			AccountCores.layer,
			CoreServers.layer,
			ShareHistoryQuery.layer,
			AccountShareStorage.layer,
			GetProject.layer,
			ChangeHistory.layer,
		),
	),
)
