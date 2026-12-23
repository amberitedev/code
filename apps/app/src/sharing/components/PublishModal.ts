import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import type { Where } from '@amberite/client-runtime/instances'
import { AccountShareStorage, PublishPreview } from '@amberite/client-runtime/queries/sharing'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { SegmentedBar } from '@amberite/ui/components/base/SegmentedBar'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { OpenedSettings, Settings } from '../../shell/open-settings.ts'
import { causeMessage } from '../../causeMessage.ts'
import { isChecked, pushStorage } from '../push-storage.ts'
import { DiffList } from './DiffList.ts'

const messages = defineMessages({
	header: { id: 'sharing.publish.header', defaultMessage: 'Push update' },
	description: {
		id: 'sharing.publish.description',
		defaultMessage: 'Your friends get these changes the next time they update.',
	},
	files: { id: 'sharing.publish.files', defaultMessage: 'Files to share' },
	blocked: { id: 'sharing.publish.blocked', defaultMessage: 'A share cannot carry this file' },
	loading: { id: 'sharing.publish.loading', defaultMessage: 'Comparing with the shared version…' },
	push: { id: 'sharing.publish.push', defaultMessage: 'Push update' },
	pushAndRestart: {
		id: 'instance.shared-instance.publish-review.push-and-restart-button',
		defaultMessage: 'Push and restart',
	},
	pushOnly: {
		id: 'instance.shared-instance.publish-review.push-only-button',
		defaultMessage: 'Push update only',
	},
	pushAndPlay: { id: 'servers.play.push-and-play', defaultMessage: 'Push update and play' },
	pushRestartAndPlay: {
		id: 'servers.play.push-restart-and-play',
		defaultMessage: 'Push, restart and play',
	},
	playDescription: {
		id: 'servers.play.share-changes-play-body',
		defaultMessage:
			'Starting the server will push these changes to all invited players. They will be asked to update their instance the next time they play.',
	},
	needsRestart: {
		id: 'instance.shared-instance.publish-review.restart-warning',
		defaultMessage: 'These changes require a server restart to take effect.',
	},
	moreOptions: {
		id: 'instance.shared-instance.publish-review.more-options',
		defaultMessage: 'More push options',
	},
	cancel: { id: 'sharing.publish.cancel', defaultMessage: 'Cancel' },
	thisPush: { id: 'sharing.publish.storage.push', defaultMessage: 'This push' },
	yourStorage: { id: 'sharing.publish.storage.account', defaultMessage: 'Your storage' },
	usedOf: { id: 'sharing.publish.storage.used-of', defaultMessage: '{used} of {limit}' },
	otherShares: { id: 'sharing.publish.storage.others', defaultMessage: 'Your other shares' },
	thisShare: { id: 'sharing.publish.storage.share', defaultMessage: 'This share, once pushed' },
	overShare: {
		id: 'sharing.publish.storage.over-share',
		defaultMessage:
			'This push may be over the {limit} one shared instance can hold. Untick some files if it is refused.',
	},
	overAccount: {
		id: 'sharing.publish.storage.over-account',
		defaultMessage:
			'This push may need more than your {limit} of shared storage. Untick some files, or free space in Settings > Sharing.',
	},
	failed: { id: 'sharing.publish.failed', defaultMessage: 'Could not push the update' },
	openSettings: {
		id: 'sharing.publish.open-settings',
		defaultMessage: 'Open Settings > Sharing',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedPush: { restart: Schema.Boolean },
	ToggledOptions: { open: Schema.Boolean },
	ToggledFile: { path: Schema.String },
	Hid: {},
	Pushed: { sharedInstanceId: Schema.String },
	/** `limit` when a storage limit refused it, which `reason` names. */
	FailedPush: { reason: Schema.String, limit: Schema.Boolean },
	ClickedSettings: {},
})

/** `pushed` is the share's id once a push went through. */
const PublishModalEvents = UiSchema.TaggedEnum({ Closed: { pushed: Schema.NullOr(Schema.String) } })

/** Pushes a new version of the instance's share, with the files chosen. */
export class PublishShare extends Command.Service<PublishShare>()('sharing/PublishShare', {
	args: {
		instanceId: Schema.String,
		filePaths: Schema.Array(Schema.String),
		removedPaths: Schema.Array(Schema.String),
		serverCoreId: Schema.NullOr(Schema.String),
	},
	success: Message,
	invalidates: ({ instanceId }) => [
		PublishPreview.entry({ where: { _tag: 'Local' }, instanceId }),
		AccountShareStorage,
	],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, filePaths, removedPaths, serverCoreId }) =>
					engine.PublishSharedInstance({ instanceId, filePaths, removedPaths, serverCoreId }).pipe(
						Effect.catchTags({ RpcClientError: Effect.die }),
						Effect.match({
							onSuccess: (share) => Message.Pushed({ sharedInstanceId: share.id }),
							onFailure: (error) =>
								Message.FailedPush({
									reason: error.message,
									limit:
										error._tag === 'PublishFailed' &&
										(error.kind === 'tooLarge' || error.kind === 'limitReached'),
								}),
						}),
					),
		),
	)
}

/** Pushes a new version of a server's own share, which its Core holds. */
export class PublishServer extends Command.Service<PublishServer>()('sharing/PublishServer', {
	args: {
		coreId: Schema.String,
		serverId: Schema.String,
		filePaths: Schema.Array(Schema.String),
		removedPaths: Schema.Array(Schema.String),
		restart: Schema.Boolean,
	},
	success: Message,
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
						Effect.matchCause({
							onSuccess: ({ sharedInstanceId }) => Message.Pushed({ sharedInstanceId }),
							onFailure: (cause) =>
								Message.FailedPush({ reason: causeMessage(cause), limit: false }),
						}),
					),
		),
	)
}

/** Nothing differs from the latest version and no file was toggled, so a push has nothing to add. */
const unchanged = (
	preview: {
		diffs: ReadonlyArray<unknown>
		files: ReadonlyArray<{ path: string; blocked: boolean }>
	},
	toggled: ReadonlyArray<string>,
) =>
	preview.diffs.length === 0 &&
	!preview.files.some((file) => !file.blocked && toggled.includes(file.path))

const settingsButton = (h: Html.H<typeof Message.Type>, intl: VIntl) =>
	Button(h, { size: 'sm' })
		.on('click', Message.ClickedSettings())
		.children(intl.formatMessage(messages.openSettings))

/**
 * What the push would hold against each storage limit, and a warning when it goes over one, unless
 * the push was `refused` for it already and says so itself.
 */
const storageMeters = (
	h: Html.H<typeof Message.Type>,
	intl: VIntl,
	preview: SharedInstancePublishPreview,
	toggled: ReadonlyArray<string>,
	storage: AsyncResult.AsyncResult<typeof AccountShareStorage.success.Type, string>,
	refused: boolean,
) => {
	const t = intl.formatMessage
	const formatBytes = useFormatBytes(intl)
	const { version, account } = pushStorage(
		preview,
		toggled,
		AsyncResult.isSuccess(storage) ? storage.value : null,
	)
	const meter = (
		label: string,
		used: number,
		limit: number,
		segments: Parameters<typeof SegmentedBar>[1]['segments'],
	) =>
		h.div
			.class('flex flex-col gap-2')
			.children(
				h.div
					.class('flex items-baseline justify-between gap-4')
					.children(
						h.span.class('font-semibold text-contrast').children(label),
						h.span
							.class('font-semibold tabular-nums', used > limit ? 'text-red' : 'text-contrast')
							.children(
								t(messages.usedOf, { used: formatBytes(used, 1), limit: formatBytes(limit, 0) }),
							),
					),
				SegmentedBar(h, { segments, legend: segments.length > 1, max: limit }),
			)
	return h.div.class('flex flex-col gap-4').children(
		meter(t(messages.thisPush), version.bytes, version.limit, [
			{
				id: 'push',
				label: t(messages.thisPush),
				value: version.bytes,
				color: version.over ? 'bg-red' : 'bg-brand',
				display: formatBytes(version.bytes, 1),
			},
		]),
		account !== null &&
			meter(t(messages.yourStorage), account.others + account.share, account.allowance, [
				{
					id: 'others',
					label: t(messages.otherShares),
					value: account.others,
					color: 'bg-gray',
					display: formatBytes(account.others, 1),
				},
				{
					id: 'share',
					label: t(messages.thisShare),
					value: account.share,
					color: account.over ? 'bg-red' : 'bg-brand',
					display: formatBytes(account.share, 1),
				},
			]),
		!refused &&
			version.over &&
			Admonition(h, {
				type: 'warning',
				body: t(messages.overShare, { limit: formatBytes(version.limit, 0) }),
			}).class('shadow-none'),
		!refused &&
			account?.over === true &&
			Admonition(h, {
				type: 'warning',
				body: t(messages.overAccount, { limit: formatBytes(account.allowance, 0) }),
				actions: [settingsButton(h, intl)],
			}).class('shadow-none'),
	)
}

const whereOf = (server: { readonly coreId: string } | undefined): Where =>
	server === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId: server.coreId, name: '' }

/**
 * What a push would change for the share's members, and which of the instance's own files go with
 * it. `serverCoreId` is the Core of a linked server the push comes from, which keeps the share's
 * home copy. With `server`, it pushes that server's own share instead, and `instanceId` is the
 * server's. The parent draws it while it is wanted and drops it on `Closed`.
 */
export const PublishModalNoDeps = Html.component({
	name: 'PublishModal',
	props: Schema.Struct({
		instanceId: Schema.String,
		serverCoreId: Schema.NullOr(Schema.String),
		server: Schema.optional(
			Schema.Struct({
				coreId: Schema.String,
				/** It runs, so what changed needs a restart to take effect. */
				running: Schema.Boolean,
				/** The server is played once the push went through. */
				thenPlay: Schema.Boolean,
			}),
		),
	}),
	model: Schema.Struct({
		toggled: Schema.Array(Schema.String),
		closing: Schema.Boolean,
		optionsOpen: Schema.Boolean,
		error: Schema.NullOr(Schema.Struct({ reason: Schema.String, limit: Schema.Boolean })),
	}),
	message: Message,
	events: PublishModalEvents,
	reads: { intl: I18n },
	queries: {
		preview: {
			query: PublishPreview,
			args: ({ props }) => ({ where: whereOf(props.server), instanceId: props.instanceId }),
		},
		storage: { query: AccountShareStorage, args: () => ({}) },
	},
}).make({
	init: () => ({ toggled: [], closing: false, optionsOpen: false, error: null }),
	update: {
		ToggledFile: ($, { path }) =>
			$.evolve({
				error: null,
				toggled: $.model.toggled.includes(path)
					? $.model.toggled.filter((each) => each !== path)
					: [...$.model.toggled, path],
			}),
		ToggledOptions: ($, { open }) => $.evolve({ optionsOpen: open }),
		ClickedPush: ($, { restart }) => {
			const preview = $.queries.preview
			if (!AsyncResult.isSuccess(preview) || preview.value === null) return $.model
			const files = preview.value.files.filter((file) => !file.blocked)
			const { instanceId, serverCoreId, server } = $.props
			const paths = {
				filePaths: files
					.filter((file) => !file.shared && isChecked(file, $.model.toggled))
					.map((file) => file.path),
				removedPaths: files
					.filter((file) => file.shared && !isChecked(file, $.model.toggled))
					.map((file) => file.path),
			}
			const next = $.evolve({ error: null, optionsOpen: false })
			return server === undefined
				? next.run(PublishShare.make({ instanceId, serverCoreId, ...paths }))
				: next.run(
						PublishServer.make({ coreId: server.coreId, serverId: instanceId, restart, ...paths }),
					)
		},
		Hid: ($) => $.evolve({ closing: true }).emit(PublishModalEvents.Closed({ pushed: null })),
		Pushed: ($, { sharedInstanceId }) =>
			$.evolve({ closing: true }).emit(PublishModalEvents.Closed({ pushed: sharedInstanceId })),
		FailedPush: ($, { reason, limit }) => $.evolve({ error: { reason, limit } }),
		// Settings take the review's place, so two modals never stack.
		ClickedSettings: ($) =>
			$.evolve({ closing: true })
				.send(Settings, OpenedSettings({ tab: 'sharing' }))
				.emit(PublishModalEvents.Closed({ pushed: null })),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const pushing = h.isRunning(PublishShare) || h.isRunning(PublishServer)
		const { server } = h.props
		const body = AsyncResult.match(h.queries.preview, {
			onInitial: () => h.p.class('m-0 text-secondary').children(t(messages.loading)),
			onFailure: ({ cause }) =>
				h.p.attr('role', 'alert').class('m-0 text-red').children(Cause.pretty(cause)),
			onSuccess: ({ value }) => {
				const needsRestart = server?.running === true && (value?.diffs.length ?? 0) > 0
				return h.div.class('flex flex-col gap-4').children(
					h.p
						.class('m-0 text-secondary')
						.children(t(server?.thenPlay ? messages.playDescription : messages.description)),
					DiffList(h, { diffs: value?.diffs ?? [], intl: h.reads.intl }),
					value !== null &&
						value.files.length > 0 &&
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.files)),
							h.div.class('flex max-h-48 flex-col gap-2 overflow-y-auto').children(
								value.files.map((file) =>
									Checkbox(h, {
										key: file.path,
										value: !file.blocked && isChecked(file, model.toggled),
										disabled: file.blocked || pushing,
										label: file.path,
										...(file.blocked ? { description: t(messages.blocked) } : {}),
										onInput: () => Message.ToggledFile({ path: file.path }),
									}),
								),
							),
						),
					value !== null &&
						storageMeters(
							h,
							h.reads.intl,
							value,
							model.toggled,
							h.queries.storage,
							model.error?.limit === true,
						),
					model.error !== null &&
						Admonition(h, {
							type: 'critical',
							header: t(messages.failed),
							body: model.error.reason,
							...(model.error.limit ? { actions: [settingsButton(h, h.reads.intl)] } : {}),
						})
							.class('shadow-none')
							.attr('role', 'alert'),
					needsRestart &&
						h.div
							.class('flex flex-row items-start gap-2 text-primary')
							.children(
								CircleAlertIcon(h).class('size-6 shrink-0 text-orange').attr('aria-hidden', 'true'),
								h.span.class('leading-6').children(t(messages.needsRestart)),
							),
					h.div.class('flex justify-end gap-2').children(
						Button(h, {}).on('click', Message.Hid()).children(t(messages.cancel)),
						needsRestart
							? SplitButton(h, {
									key: 'push',
									type: 'colored',
									color: 'orange',
									disabled: pushing,
									menuLabel: t(messages.moreOptions),
									open: model.optionsOpen,
									onOpenChange: (open) => Message.ToggledOptions({ open }),
									options: [
										{
											id: 'push-only',
											label: t(messages.pushOnly),
											icon: UploadIcon,
											onPick: Message.ClickedPush({ restart: false }),
										},
									],
									primary: Button(h, { type: 'colored', color: 'orange', loading: pushing })
										.on('click', Message.ClickedPush({ restart: true }))
										.children(
											RotateCounterClockwiseIcon(h),
											t(server?.thenPlay ? messages.pushRestartAndPlay : messages.pushAndRestart),
										),
								})
							: Button(h, {
									type: 'colored',
									color: 'brand',
									loading: pushing,
									// A server's share takes a push with nothing changed, as its players' first version.
									disabled:
										server === undefined && value !== null && unchanged(value, model.toggled),
								})
									.on('click', Message.ClickedPush({ restart: false }))
									.children(
										UploadIcon(h),
										t(server?.thenPlay ? messages.pushAndPlay : messages.push),
									),
					),
				)
			},
		})
		return NewModal(h, {
			props: {
				open: !model.closing,
				header: t(messages.header),
				maxWidth: '544px',
				width: '544px',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: { body },
		})
	},
})

export const PublishModal = PublishModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			PublishPreview.layer,
			AccountShareStorage.layer,
			PublishShare.layer,
			PublishServer.layer,
		),
	),
)
