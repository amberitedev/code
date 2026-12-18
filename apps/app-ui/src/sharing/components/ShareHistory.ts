import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { Where } from '@amberite/client-runtime/instances'
import {
	ShareHistory as ShareHistoryQuery,
	ShareUpdatePreview,
} from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { useRelativeTime } from '@amberite/effect-ui/composables/how-ago'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import RestoreIcon from '@modrinth/assets/icons/restore.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Cause from 'effect/Cause'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DiffList } from './DiffList.ts'

const messages = defineMessages({
	emptyHeading: { id: 'sharing.history.empty-heading', defaultMessage: 'No history yet' },
	emptyDescription: {
		id: 'sharing.history.empty-description',
		defaultMessage: 'Each update you push to your friends shows here, to restore later.',
	},
	failedHeading: { id: 'sharing.history.failed-heading', defaultMessage: 'Unable to load history' },
	version: { id: 'sharing.history.version', defaultMessage: 'Version {version}' },
	latest: { id: 'sharing.history.latest', defaultMessage: 'Latest' },
	details: {
		id: 'sharing.history.details',
		defaultMessage:
			'{loader} {loaderVersion} · Minecraft {gameVersion} · {count, plural, one {# item} other {# items}}',
	},
	changes: { id: 'sharing.history.changes', defaultMessage: 'Changes' },
	restore: { id: 'sharing.history.restore', defaultMessage: 'Restore' },
	restoreTitle: {
		id: 'sharing.history.restore-title',
		defaultMessage: 'Restore version {version}',
	},
	restoreDescription: {
		id: 'sharing.history.restore-description',
		defaultMessage:
			'Your instance goes back to this version. Your friends keep the latest version until you push again.',
	},
	delete: { id: 'sharing.history.delete', defaultMessage: 'Delete' },
	deleteTitle: { id: 'sharing.history.delete-title', defaultMessage: 'Delete version {version}' },
	deleteDescription: {
		id: 'sharing.history.delete-description',
		defaultMessage: 'This version can no longer be restored.',
	},
	failed: { id: 'sharing.history.failed', defaultMessage: 'Could not change the history' },
})

const Change = Schema.TaggedUnion({
	Restore: { version: Schema.Number },
	Delete: { version: Schema.Number },
})

const Message = UiSchema.TaggedEnum({
	Toggled: { version: Schema.Number },
	Asked: { change: Schema.NullOr(Change) },
	Confirmed: {},
	Done: {},
	Failed: { reason: Schema.String },
})

/**
 * Restores a pushed version to the owner's instance, or deletes one, wherever the instance lives.
 * A restore starts an install, which shows its own progress.
 */
export class ChangeHistory extends Command.Service<ChangeHistory>()('sharing/ChangeHistory', {
	args: { where: Where, instanceId: Schema.String, change: Change },
	success: Message,
	invalidates: ({ where, instanceId }) => [
		ShareHistoryQuery.entry({ where, instanceId }),
		ShareUpdatePreview.entry({ instanceId }),
	],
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
						onFailure: (error) => Message.Failed({ reason: error.message }),
					}),
				)
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

/**
 * The versions an owner's instance pushed to its share, newest first, with what each changed, to
 * restore or delete. A member's instance has none.
 */
export const ShareHistoryNoDeps = Html.component({
	name: 'ShareHistory',
	props: Schema.Struct({ where: Where, instanceId: Schema.String }),
	model: Schema.Struct({
		open: Schema.Array(Schema.Number),
		asked: Schema.NullOr(Change),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		history: {
			query: ShareHistoryQuery,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
	},
}).make({
	init: () => ({ open: [], asked: null }),
	update: {
		Toggled: ($, { version }) =>
			$.evolve({
				open: $.model.open.includes(version)
					? $.model.open.filter((each) => each !== version)
					: [...$.model.open, version],
			}),
		Asked: ($, { change }) => $.evolve({ asked: change }),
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
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.failed),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const ago = useRelativeTime(h.reads.intl)
		const busy = h.isRunning(ChangeHistory)
		const asked = model.asked
		const confirm = ConfirmModal(h, {
			key: 'confirm',
			props: {
				open: asked !== null,
				title:
					asked === null
						? ''
						: t(asked._tag === 'Restore' ? messages.restoreTitle : messages.deleteTitle, {
								version: asked.version,
							}),
				description:
					asked === null
						? ''
						: t(
								asked._tag === 'Restore' ? messages.restoreDescription : messages.deleteDescription,
							),
				proceedIcon: asked?._tag === 'Restore' ? RestoreIcon : TrashIcon,
				proceedLabel: t(asked?._tag === 'Restore' ? messages.restore : messages.delete),
				danger: asked?._tag !== 'Restore',
				markdown: false,
			},
			onEmit: {
				Proceed: () => Message.Confirmed(),
				Hide: () => Message.Asked({ change: null }),
				AfterHide: () => undefined,
			},
		})
		return AsyncResult.match(h.queries.history, {
			onInitial: () => h.div.class('h-64'),
			onFailure: ({ cause }) =>
				EmptyState(h, {
					type: 'no-connection',
					heading: t(messages.failedHeading),
					description: Cause.pretty(cause),
				}),
			onSuccess: ({ value }) =>
				value.length === 0
					? EmptyState(h, {
							type: 'no-documents',
							heading: t(messages.emptyHeading),
							description: t(messages.emptyDescription),
						})
					: h.div.class('flex flex-col gap-2').children(
							value.map((entry, index) => {
								const open = model.open.includes(entry.version)
								return h.div
									.key(String(entry.version))
									.class('flex flex-col gap-3 rounded-2xl bg-surface-3 p-4')
									.children(
										h.div.class('flex flex-wrap items-center gap-3').children(
											h.button
												.class(
													'flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-none bg-transparent p-0 text-left',
												)
												.attr('aria-expanded', open ? 'true' : 'false')
												.on('click', Message.Toggled({ version: entry.version }))
												.children(
													ChevronDownIcon(h).class(
														'size-5 shrink-0 text-secondary transition-transform',
														open ? '' : '-rotate-90',
													),
													h.div.class('flex min-w-0 flex-col').children(
														h.span
															.class('flex items-center gap-2 font-semibold text-contrast')
															.children(
																t(messages.version, { version: entry.version }),
																index === 0 &&
																	h.span
																		.class(
																			'rounded-full bg-brand-highlight px-2 text-xs text-brand',
																		)
																		.children(t(messages.latest)),
																h.span
																	.class('font-normal text-secondary')
																	.children(ago(entry.created)),
															),
														h.span.class('truncate text-sm text-secondary').children(
															t(messages.details, {
																loader: entry.loader,
																loaderVersion: entry.loaderVersion,
																gameVersion: entry.gameVersion,
																count: entry.contentCount,
															}),
														),
													),
												),
											Button(h, { size: 'sm', disabled: busy })
												.on(
													'click',
													Message.Asked({ change: { _tag: 'Restore', version: entry.version } }),
												)
												.children(RestoreIcon(h), t(messages.restore)),
											index > 0 &&
												Button(h, { size: 'sm', type: 'quiet', color: 'red', disabled: busy })
													.on(
														'click',
														Message.Asked({ change: { _tag: 'Delete', version: entry.version } }),
													)
													.children(TrashIcon(h), t(messages.delete)),
										),
										open && DiffList(h, { diffs: entry.diffs, intl: h.reads.intl }),
									)
							}),
							confirm,
						),
		})
	},
})

export const ShareHistory = ShareHistoryNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareHistoryQuery.layer, ChangeHistory.layer)),
)
