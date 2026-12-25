import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { Where } from '@amberite/client-runtime/instances'
import { AccountShareStorage, PublishPreview } from '@amberite/client-runtime/queries/sharing'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'
import { MAX_SHARE_BYTES } from '@amberite/contracts/limits'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { Tabs } from '@amberite/ui/components/base/Tabs'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { SharedFilesStorageMeter } from '@amberite/ui/components/sharing/SharedFilesStorageMeter'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { ContentDiffList } from '@amberite/ui/layouts/shared/installation-settings/components/ContentDiffList'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { isBehind, LinkedServer } from '../linked-servers.ts'
import { EndedUpload, Pushes, StartedPush, StartedUpload } from '../pushes.ts'
import { shareDiffItems } from '../share-diff.ts'
import { ShareFailed, shareFailed, shareFailedNotification } from '../share-errors.ts'

const messages = defineMessages({
	header: {
		id: 'instance.shared-instance.publish-review.header',
		defaultMessage: 'Push update',
	},
	changesTab: {
		id: 'instance.shared-instance.publish-review.changes-tab',
		defaultMessage: 'Changes',
	},
	filesTab: { id: 'instance.shared-instance.publish-review.files-tab', defaultMessage: 'Files' },
	changesDescription: {
		id: 'instance.shared-instance.publish-review.changes-description',
		defaultMessage:
			"Review the changes we've detected since your last update. These will automatically be included when you push.",
	},
	filesDescription: {
		id: 'instance.shared-instance.publish-review.files-description',
		defaultMessage:
			"You can also include individual files alongside the detected changes. Select any additional files you'd like to publish.",
	},
	publishButton: {
		id: 'instance.shared-instance.publish-review.publish-button',
		defaultMessage: 'Push update',
	},
	pushAndRestartButton: {
		id: 'instance.shared-instance.publish-review.push-and-restart-button',
		defaultMessage: 'Push and restart',
	},
	pushOnlyButton: {
		id: 'instance.shared-instance.publish-review.push-only-button',
		defaultMessage: 'Push update only',
	},
	pushAndPlay: { id: 'servers.play.push-and-play', defaultMessage: 'Push update and play' },
	pushRestartAndPlay: {
		id: 'servers.play.push-restart-and-play',
		defaultMessage: 'Push, restart and play',
	},
	pushAndStart: { id: 'servers.power.push-and-start', defaultMessage: 'Push update and start' },
	pushAndRestart: {
		id: 'servers.power.push-and-restart',
		defaultMessage: 'Push update and restart',
	},
	restartDescription: {
		id: 'servers.power.share-changes-restart-body',
		defaultMessage:
			'Restarting the server will push these changes to all invited players. They will be asked to update their instance the next time they play.',
	},
	startDescription: {
		id: 'servers.play.share-changes-play-body',
		defaultMessage:
			'Starting the server will push these changes to all invited players. They will be asked to update their instance the next time they play.',
	},
	restartWarning: {
		id: 'instance.shared-instance.publish-review.restart-warning',
		defaultMessage: 'These changes require a server restart to take effect.',
	},
	moreOptions: {
		id: 'instance.shared-instance.publish-review.more-options',
		defaultMessage: 'More push options',
	},
	addedLabel: {
		id: 'instance.shared-instance.publish-review.added-label',
		defaultMessage: 'Added',
	},
	removedLabel: {
		id: 'instance.shared-instance.publish-review.removed-label',
		defaultMessage: 'Removed',
	},
	fileTypeNotAllowed: {
		id: 'instance.shared-instance.publish-review.file-type-not-allowed',
		defaultMessage: "You're not allowed to push this file type.",
	},
	refreshingChanges: {
		id: 'servers.play.refreshing-preview',
		defaultMessage: 'Refreshing changes…',
	},
	changesError: {
		id: 'servers.play.preview-error',
		defaultMessage: 'Could not refresh the changes. Retry before publishing.',
	},
	retry: { id: 'servers.play.retry', defaultMessage: 'Retry' },
	playersHeader: {
		id: 'instance.linked-servers.players-online.header',
		defaultMessage: 'Players are online',
	},
	playersBody: {
		id: 'instance.linked-servers.players-online.body',
		defaultMessage:
			'{count, plural, one {# player is} other {# players are}} on the server. Restarting now disconnects them.',
	},
	restartNow: {
		id: 'instance.linked-servers.players-online.restart-now',
		defaultMessage: 'Restart now',
	},
	applyOnNextStop: {
		id: 'instance.linked-servers.players-online.apply-on-next-stop',
		defaultMessage: 'Apply on next stop',
	},
})

const PUSH_LABELS = {
	push: messages.publishButton,
	play: messages.pushAndPlay,
	start: messages.pushAndStart,
	restart: messages.pushAndRestart,
}

const Tab = Schema.Literals(['changes', 'files'])

const Message = UiSchema.TaggedEnum({
	SelectedTab: { tab: Tab },
	SelectedFiles: { selected: Schema.Array(Schema.String) },
	ToggledMenu: { open: Schema.Boolean },
	ChangedPreview: {},
	ClickedRetry: {},
	ClickedPush: { restart: Schema.Boolean },
	/** Whether to restart with players on; null goes back to the review. */
	AnsweredPlayers: { restart: Schema.NullOr(Schema.Boolean) },
	Hid: {},
	Pushed: { sharedInstanceId: Schema.String, restart: Schema.Boolean },
	FailedPush: { failed: ShareFailed },
	/** An instance's push is over; `error` is why it did not go through. */
	Reported: {
		sharedInstanceId: Schema.NullOr(Schema.String),
		restart: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
		at: Schema.Number,
		details: Schema.NullOr(Schema.String),
	},
})
type Message = typeof Message.Type

/**
 * `pushed` is the share's id once a push went through, and `restart` whether the servers that
 * follow it are to restart for it.
 */
const PublishModalEvents = UiSchema.TaggedEnum({
	Closed: { pushed: Schema.NullOr(Schema.String), restart: Schema.optional(Schema.Boolean) },
})

/** Pushes a new version of the instance's share with the files chosen, and answers the share's id. */
export class PublishShare extends Command.Service<PublishShare>()('sharing/PublishShare', {
	args: {
		instanceId: Schema.String,
		filePaths: Schema.Array(Schema.String),
		removedPaths: Schema.Array(Schema.String),
		serverCoreId: Schema.NullOr(Schema.String),
	},
	success: Schema.String,
	error: ShareFailed,
	invalidates: ({ instanceId }) => [
		PublishPreview.entry({ where: { _tag: 'Local' }, instanceId }),
		AccountShareStorage,
	],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (push) =>
				engine.PublishSharedInstance(push).pipe(
					Effect.catchTags({ RpcClientError: Effect.die }),
					Effect.map((share) => share.id),
					Effect.mapError(shareFailed),
				),
		),
	)
}

/** The engine's report of the instance's push that just ended, and when that was. */
export class ReadPushReport extends Command.Service<ReadPushReport>()('sharing/ReadPushReport', {
	args: { instanceId: Schema.String },
	success: Schema.Struct({ at: Schema.Number, details: Schema.NullOr(Schema.String) }),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					Effect.all({
						at: Clock.currentTimeMillis,
						details: engine
							.GetSharedInstancePublishSupportDetails({ instanceId })
							.pipe(Effect.catchCause(() => Effect.succeed(null))),
					}),
		),
	)
}

/** Pushes a new version of a server's own share, which its Core holds, and answers the share's id. */
export class PublishServer extends Command.Service<PublishServer>()('sharing/PublishServer', {
	args: {
		coreId: Schema.String,
		serverId: Schema.String,
		filePaths: Schema.Array(Schema.String),
		removedPaths: Schema.Array(Schema.String),
		restart: Schema.Boolean,
	},
	success: Schema.String,
	error: ShareFailed,
	invalidates: () => [PublishPreview, AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, ...push }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.ShareServer(push)),
					).pipe(
						Effect.map((share) => share.sharedInstanceId),
						Effect.mapError(shareFailed),
					),
		),
	)
}

class RetryPreview extends Command.Service<RetryPreview>()('sharing/RetryPreview', {
	args: { where: Where, instanceId: Schema.String },
	invalidates: (preview) => [PublishPreview.entry(preview)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** What a member's push carries: nothing, as only the owner makes versions. */
const memberPreview = (sharedInstanceId: string): SharedInstancePublishPreview => ({
	sharedInstanceId,
	latestVersion: 0,
	diffs: [],
	files: [],
})

/** The files the owner picked: newly for this version, and the shared ones it stops sharing. */
const picked = (preview: SharedInstancePublishPreview, selected: ReadonlyArray<string> | null) => {
	const files = preview.files.filter((file) => !file.blocked)
	const chosen = files.filter((file) =>
		selected === null ? file.shared : selected.includes(file.path),
	)
	return {
		chosen: chosen.map((file) => file.path),
		added: chosen.filter((file) => !file.shared).map((file) => file.path),
		removed: files.filter((file) => file.shared && !chosen.includes(file)).map((file) => file.path),
		bytes: chosen.reduce((total, file) => total + file.size, 0),
	}
}

const whereOf = (server: { readonly coreId: string } | undefined): Where =>
	server === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId: server.coreId, name: '' }

/**
 * The review every push goes through: what changed for the share's members, and which of the
 * instance's own files go with it. It closes at an instance's push, which runs on while this stays
 * mounted, and once a server's is done. The parent drops it on `Closed`.
 */
export const PublishModalNoDeps = Html.component({
	name: 'PublishModal',
	props: Schema.Struct({
		instanceId: Schema.String,
		/** The Core of a linked server the push comes from, which keeps the share's home copy. */
		serverCoreId: Schema.NullOr(Schema.String),
		/** The servers to have apply the push. With any, it asks about restarting them. */
		servers: Schema.optional(Schema.Array(LinkedServer)),
		/** Pushes this server's own share, with `instanceId` the server's. */
		server: Schema.optional(
			Schema.Struct({
				coreId: Schema.String,
				/** It runs, so what changed needs a restart to take effect. */
				running: Schema.Boolean,
				/** What its parent has the server do once the push went through. */
				before: Schema.NullOr(Schema.Literals(['play', 'start', 'restart'])),
			}),
		),
		/** A member's share: nothing is published, and only their servers apply its latest version. */
		memberOf: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		/** `pushing` is a server's push, which the review waits for. */
		phase: Schema.Literals(['review', 'players', 'pushing', 'closed']),
		tab: Tab,
		/** Null until the owner picks; the files shared already are in. */
		selected: Schema.NullOr(Schema.Array(Schema.String)),
		menuOpen: Schema.Boolean,
	}),
	message: Message,
	events: PublishModalEvents,
	reads: { intl: I18n },
	queries: {
		preview: {
			query: PublishPreview,
			args: ({ props }) =>
				props.memberOf === undefined
					? { where: whereOf(props.server), instanceId: props.instanceId }
					: undefined,
			onChange: () => Message.ChangedPreview(),
		},
	},
}).make({
	init: () => ({ phase: 'review', tab: 'changes', selected: null, menuOpen: false }),
	update: ($, message) => {
		const { props, model } = $
		const servers = props.servers ?? []
		const push = (restart: boolean) => {
			if (props.memberOf !== undefined) {
				return $.evolve({ phase: 'closed' }).emit(
					PublishModalEvents.Closed({ pushed: props.memberOf, restart }),
				)
			}
			const preview = $.queries.preview
			if (!AsyncResult.isSuccess(preview) || preview.value === null) return $.model
			const { diffs, sharedInstanceId } = preview.value
			const { added, removed } = picked(preview.value, model.selected)
			const outcome = Command.match({
				onSuccess: (sharedInstanceId: string) => Message.Pushed({ sharedInstanceId, restart }),
				onFailure: (failed: ShareFailed) => Message.FailedPush({ failed }),
			})
			// A server's share takes a push with nothing changed, as its players' first version.
			if (props.server !== undefined) {
				return $.evolve({ phase: 'pushing', menuOpen: false }).run(
					PublishServer.make({
						coreId: props.server.coreId,
						serverId: props.instanceId,
						filePaths: added,
						removedPaths: removed,
						restart,
					}).pipe(outcome),
				)
			}
			// Nothing new for the share, so only the servers behind it have something to do.
			if (diffs.length === 0 && added.length === 0 && removed.length === 0) {
				return $.evolve({ phase: 'closed' }).emit(
					PublishModalEvents.Closed({ pushed: sharedInstanceId, restart }),
				)
			}
			return $.evolve({ phase: 'closed' })
				.send(Pushes, StartedPush({ instanceId: props.instanceId }))
				.send(Pushes, StartedUpload({ instanceId: props.instanceId }))
				.run(
					PublishShare.make({
						instanceId: props.instanceId,
						serverCoreId: props.serverCoreId,
						filePaths: added,
						removedPaths: removed,
					}).pipe(outcome),
				)
		}
		const report = (outcome: {
			readonly sharedInstanceId: string | null
			readonly restart: boolean
			readonly error: string | null
		}) =>
			ReadPushReport.make({ instanceId: props.instanceId }).pipe(
				Command.map((read) => Message.Reported({ ...outcome, ...read })),
			)
		return Message.match(message, {
			SelectedTab: ({ tab }) => $.evolve({ tab }),
			SelectedFiles: ({ selected }) => $.evolve({ selected }),
			ToggledMenu: ({ open }) => $.evolve({ menuOpen: open }),
			ChangedPreview: () => {
				const { preview } = $.queries
				if (model.phase !== 'review' && model.phase !== 'players') return $.model
				const close = (failed: Parameters<typeof shareFailedNotification>[1]) =>
					$.evolve({ phase: 'closed' })
						.send(Notifications, shareFailedNotification($.reads.intl, failed, true))
						.emit(PublishModalEvents.Closed({ pushed: null }))
				// The share is gone, so there is nothing left to push to.
				if (AsyncResult.isSuccess(preview) && preview.value === null)
					return close({ kind: 'deleted', reason: '' })
				// Only a server's review offers to try again.
				if (props.server === undefined && AsyncResult.isFailure(preview) && !preview.waiting)
					return close(
						Option.match(AsyncResult.error(preview), {
							onNone: () => new ShareFailed({ kind: 'other', reason: causeMessage(preview.cause) }),
							onSome: shareFailed,
						}),
					)
				return $.model
			},
			ClickedRetry: () =>
				$.run(
					RetryPreview.make({
						where: whereOf(props.server),
						instanceId: props.instanceId,
					}).pipe(Command.asNoop),
				),
			ClickedPush: ({ restart }) =>
				restart && servers.some((server) => server.players > 0)
					? $.evolve({ phase: 'players' })
					: push(restart),
			AnsweredPlayers: ({ restart }) =>
				restart === null ? $.evolve({ phase: 'review' }) : push(restart),
			// Closing would stop a server's push half way.
			Hid: () =>
				model.phase === 'pushing'
					? $.model
					: $.evolve({ phase: 'closed' }).emit(PublishModalEvents.Closed({ pushed: null })),
			Pushed: ({ sharedInstanceId, restart }) =>
				props.server === undefined
					? $.run(report({ sharedInstanceId, restart, error: null }))
					: $.evolve({ phase: 'closed' }).emit(
							PublishModalEvents.Closed({ pushed: sharedInstanceId, restart }),
						),
			// A server's review stays open, with the files picked.
			FailedPush: ({ failed }) => {
				const notification = shareFailedNotification($.reads.intl, failed, true)
				return props.server === undefined
					? $.send(Notifications, notification).run(
							report({ sharedInstanceId: null, restart: false, error: failed.reason }),
						)
					: $.evolve({ phase: 'review' }).send(Notifications, notification)
			},
			Reported: ({ sharedInstanceId, restart, error, at, details }) =>
				$.send(
					Pushes,
					EndedUpload({ instanceId: props.instanceId, ended: { at, error, details } }),
				).emit(PublishModalEvents.Closed({ pushed: sharedInstanceId, restart })),
		})
	},
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const { servers = [], memberOf, server } = h.props
		const pushing = model.phase === 'pushing'
		const { preview: loaded } = h.queries
		const failed = server !== undefined && AsyncResult.isFailure(loaded)
		const preview =
			memberOf !== undefined
				? memberPreview(memberOf)
				: AsyncResult.isSuccess(loaded)
					? loaded.value
					: null
		const { chosen, added, removed, bytes } =
			preview === null
				? { chosen: [], added: [], removed: [], bytes: 0 }
				: picked(preview, model.selected)
		const restarts =
			server === undefined
				? servers.length > 0
				: server.running &&
					server.before !== 'restart' &&
					preview !== null &&
					preview.diffs.length > 0
		// A member's server can always be told to apply the latest version.
		const behind =
			memberOf !== undefined ||
			(preview !== null && servers.some((server) => isBehind(server, preview)))
		const disabled =
			preview === null ||
			(memberOf === undefined && loaded.waiting) ||
			pushing ||
			bytes > MAX_SHARE_BYTES ||
			(server === undefined &&
				!behind &&
				preview.diffs.length === 0 &&
				added.length === 0 &&
				removed.length === 0)
		const changes = model.tab === 'changes'

		const body = h.div.children(
			h.div.class('flex flex-col gap-4 px-6 py-4').children(
				Tabs(h, {
					value: model.tab,
					size: 'large',
					tabs: [
						{ value: 'changes', label: t(messages.changesTab) },
						{ value: 'files', label: t(messages.filesTab) },
					],
					onChange: ({ value }) =>
						Message.SelectedTab({ tab: value === 'files' ? 'files' : 'changes' }),
				}),
				h.p
					.class('m-0 text-base text-primary')
					.children(
						t(
							!changes
								? messages.filesDescription
								: server?.before === 'restart'
									? messages.restartDescription
									: server?.before
										? messages.startDescription
										: messages.changesDescription,
						),
					),
				failed &&
					(loaded.waiting
						? h.p.class('m-0').children(t(messages.refreshingChanges))
						: Admonition(h, {
								type: 'critical',
								header: t(messages.changesError),
								body: causeMessage(loaded.cause),
								actions: [
									Button(h).on('click', Message.ClickedRetry()).children(t(messages.retry)),
								],
							}).attr('role', 'alert')),
			),
			h.div.class(!changes && 'hidden').children(
				ContentDiffList(h, {
					props: {
						diffs: shareDiffItems(preview?.diffs ?? []),
						addedLabel: t(messages.addedLabel),
						removedLabel: t(messages.removedLabel),
					},
				}),
			),
			h.div.class(changes && 'hidden').children(
				FileTreeSelect(h, {
					props: {
						items: (preview?.files ?? []).map(({ path, size, blocked }) => ({
							path,
							size,
							disabled: blocked,
							disabledTooltip: blocked ? t(messages.fileTypeNotAllowed) : undefined,
						})),
						selected: chosen,
						class:
							'max-h-[clamp(120px,calc(100vh-470px),336px)] overflow-y-auto border-0 border-y border-solid border-surface-5',
					},
					onEmit: {
						Changed: ({ selected }) => Message.SelectedFiles({ selected }),
						Opened: () => undefined,
					},
				}),
				h.div
					.class('flex flex-col gap-4 px-6 pt-4')
					.children(SharedFilesStorageMeter(h, { intl, used: bytes, limit: MAX_SHARE_BYTES })),
			),
		)

		const actions = h.div.class('flex flex-col gap-4 p-2').children(
			restarts &&
				h.div
					.class('flex flex-row items-start gap-2 text-primary')
					.children(
						CircleAlertIcon(h).class('size-6 shrink-0 text-orange'),
						h.span.class('leading-6').children(t(messages.restartWarning)),
					),
			h.div.class('flex flex-row justify-end gap-2').children(
				Button(h, { type: 'outlined', disabled: pushing })
					.on('click', Message.Hid())
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
				restarts
					? SplitButton(h, {
							key: 'push',
							type: 'colored',
							color: 'orange',
							disabled,
							primary: Button(h, { type: 'colored', color: 'orange', disabled, loading: pushing })
								.on('click', Message.ClickedPush({ restart: true }))
								.children(
									RotateCounterClockwiseIcon(h).attr('aria-hidden', 'true'),
									t(
										server?.before === 'play'
											? messages.pushRestartAndPlay
											: messages.pushAndRestartButton,
									),
								),
							menuLabel: t(messages.moreOptions),
							options: [
								{
									id: 'push-only',
									label: t(messages.pushOnlyButton),
									icon: UploadIcon,
									onPick: Message.ClickedPush({ restart: false }),
								},
							],
							open: model.menuOpen,
							onOpenChange: (open) => Message.ToggledMenu({ open }),
						})
					: Button(h, { type: 'colored', color: 'brand', disabled, loading: pushing })
							.on('click', Message.ClickedPush({ restart: false }))
							.children(
								UploadIcon(h).attr('aria-hidden', 'true'),
								t(PUSH_LABELS[server?.before ?? 'push']),
							),
			),
		)

		return h.div.class('contents').children(
			NewModal(h, {
				key: 'review',
				props: {
					// It opens once there is something to review.
					open: (model.phase === 'review' || pushing) && (preview !== null || failed),
					blockHide: pushing,
					header: t(messages.header),
					...(restarts ? { fade: 'warning' as const } : {}),
					maxWidth: '544px',
					width: '544px',
					noPadding: true,
					scrollable: true,
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: { body, actions },
			}),
			NewModal(h, {
				key: 'players',
				props: { open: model.phase === 'players', header: t(messages.playersHeader) },
				onEmit: {
					Hide: () => Message.AnsweredPlayers({ restart: null }),
					AfterHide: () => undefined,
				},
				slots: {
					body: h.div.class('flex max-w-[30rem] flex-col gap-6').children(
						h.p.class('m-0').children(
							t(messages.playersBody, {
								count: servers.reduce((total, server) => total + server.players, 0),
							}),
						),
						h.div.class('flex flex-wrap justify-end gap-2').children(
							Button(h, { type: 'outlined' })
								.on('click', Message.AnsweredPlayers({ restart: null }))
								.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							Button(h, { type: 'outlined' })
								.on('click', Message.AnsweredPlayers({ restart: false }))
								.children(t(messages.applyOnNextStop)),
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.AnsweredPlayers({ restart: true }))
								.children(UpdatedIcon(h).attr('aria-hidden', 'true'), t(messages.restartNow)),
						),
					),
				},
			}),
		)
	},
})

export const PublishModal = PublishModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			PublishPreview.layer,
			PublishShare.layer,
			PublishServer.layer,
			ReadPushReport.layer,
			RetryPreview.layer,
		),
	),
)
