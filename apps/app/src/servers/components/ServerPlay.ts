import { ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import {
	JoinedShare,
	PublishPreview,
	ShareJoinPreview,
} from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import { Server } from '@amberite/contracts/core'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import {
	initialInvitedPlayersView,
	InvitedPlayersTable,
} from '@amberite/ui/components/sharing/InvitedPlayersTable'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { nameOf } from '@amberite/ui/utils/names'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { MinecraftRequiredModal } from '../../playing/components/MinecraftRequiredModal.ts'
import { AppRoute } from '../../routes.ts'
import { AddedPopup, Popups } from '../../shell/popups.ts'
import { InstallShare, JoinShare } from '../../sharing/components/JoinShare.ts'
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { MembersView } from '../../sharing/components/ShareTab.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { ShareFailed, shareFailedNotification } from '../../sharing/share-errors.ts'
import { DownloadFromCore, Transfer } from '../files.ts'
import { PlayOutcome, PlayServer } from '../play.ts'
import { ChangePlayer, playersLeft, PrepareInvites, ReloadPlayers } from '../players.ts'
import { isUp, joinAddress } from '../servers.ts'
import { InviteServerPlayersModal } from './InviteServerPlayersModal.ts'

const messages = defineMessages({
	appTitle: { id: 'servers.play.amberite.title', defaultMessage: 'Play with Amberite' },
	appDescription: {
		id: 'servers.play.amberite.description',
		defaultMessage:
			'The easiest way to play is with Amberite, which automatically installs all the required content for you and the players on your server.',
	},
	play: { id: 'servers.play.card.app.play-button', defaultMessage: 'Play server' },
	launcherTitle: {
		id: 'servers.play.card.launcher.title',
		defaultMessage: 'Using a different launcher?',
	},
	launcherDescription: {
		id: 'servers.play.card.launcher.description',
		defaultMessage:
			'Install the required content using your preferred launcher, then add the server address in-game to join.',
	},
	download: {
		id: 'servers.play.card.launcher.download-button',
		defaultMessage: 'Download modpack',
	},
	copyAddress: { id: 'servers.play.card.address.copy', defaultMessage: 'Copy server address' },
	addressCopied: {
		id: 'servers.play.card.address.copied',
		defaultMessage: 'Server address copied',
	},
	players: { id: 'servers.play.players.title', defaultMessage: 'Invited players' },
	playersError: {
		id: 'servers.play.players-error',
		defaultMessage: 'Could not load invited players',
	},
	pushUpdate: { id: 'servers.play.push-update', defaultMessage: 'Push update' },
	removePlayer: { id: 'servers.play.remove-player', defaultMessage: 'Remove player' },
	removeDescription: {
		id: 'servers.play.remove-description',
		defaultMessage:
			'Remove {username} from this server? They stop getting its content updates. This does not ban them from the Minecraft server.',
	},
	downloadFailed: { id: 'servers.download.failed.title', defaultMessage: 'Download failed' },
})

const Dialog = Schema.Literals(['invite', 'push', 'pushAndPlay', 'minecraft'])

const Message = UiSchema.TaggedEnum({
	ClickedPlay: {},
	Played: { outcome: PlayOutcome },
	NeededMinecraft: {},
	AcceptedInstall: {
		share: JoinedShare,
		preview: ShareJoinPreview.success,
		sandbox: Schema.Boolean,
	},
	Installing: { instanceId: Schema.String },
	FailedInstall: { failed: ShareFailed },
	ClosedInstall: {},
	ClosedUpdate: { updated: Schema.Boolean },
	ClickedDownload: {},
	Downloaded: { transfer: Transfer },
	ClickedCopyAddress: { address: Schema.String },
	CopiedAddress: {},
	FailedCopy: {},
	EndedCopied: {},
	ClickedInvite: {},
	ReadyToInvite: {},
	Opened: { dialog: Dialog },
	ClosedDialog: {},
	ClosedPush: { pushed: Schema.Boolean },
	ClickedRetry: {},
	Retried: {},
	ChangedView: { view: MembersView },
	ClickedRemove: { user: SearchUser },
	ConfirmedRemove: {},
	ClosedRemove: {},
	Removed: {},
	Failed: { reason: Schema.String },
})

const CopyJoinAddress = Command.make(
	'servers/CopyJoinAddress',
	{ args: { address: Schema.String } },
	({ address }) =>
		Effect.tryPromise({
			try: () => navigator.clipboard.writeText(address),
			catch: () => 'The clipboard refused it.',
		}).pipe(
			Effect.match({
				onSuccess: () => Message.CopiedAddress(),
				onFailure: () => Message.FailedCopy(),
			}),
		),
)

const EndCopied = Command.make('servers/EndCopiedAddress', { mode: 'switch' }, () =>
	Effect.sleep('2 seconds').pipe(Effect.as(Message.EndedCopied())),
)

const instanceRoute = (instanceId: string): typeof AppRoute.Type => ({
	_tag: 'InstanceContent',
	params: { id: instanceId },
	search: {},
})

/**
 * A server's Play tab: joining it from this computer, what players on other launchers need, and
 * who its owner invited.
 */
export const ServerPlay = Html.component({
	name: 'ServerPlay',
	props: Schema.Struct({
		coreId: Schema.String,
		server: Server,
		isOwner: Schema.Boolean,
		/** Why nothing can be played or changed now, such as a backup being made. */
		busy: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		dialog: Schema.NullOr(Dialog),
		copied: Schema.Boolean,
		/** The server's share while the user decides on installing it. */
		installing: Schema.NullOr(JoinedShare),
		/** The instance that has to update before it can join. */
		updating: Schema.NullOr(Schema.String),
		removing: Schema.NullOr(SearchUser),
		view: MembersView,
	}),
	restore: (model) => ({
		...model,
		dialog: null,
		copied: false,
		installing: null,
		updating: null,
		removing: null,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		players: {
			query: ServerPlayers,
			args: ({ props: { coreId, server, isOwner } }) =>
				isOwner && server.sharedInstanceId !== null
					? { coreId, serverId: server.serverId }
					: undefined,
		},
		// The share of an instance it follows is pushed from that instance.
		preview: {
			query: PublishPreview,
			args: ({ props: { coreId, server, isOwner } }) =>
				isOwner && server.sharedInstanceId !== null && server.linkedInstance === null
					? {
							where: { _tag: 'Core' as const, coreId, name: '' },
							instanceId: server.serverId,
						}
					: undefined,
		},
	},
})
	.make({
		init: () => ({
			dialog: null,
			copied: false,
			installing: null,
			updating: null,
			removing: null,
			view: initialInvitedPlayersView,
		}),
		update: {
			ClickedPlay: ($) => {
				const { preview } = $.queries
				const unshared = AsyncResult.isSuccess(preview) && (preview.value?.diffs.length ?? 0) > 0
				return unshared ? $.evolve({ dialog: 'pushAndPlay' }) : $.run(playServer($.props))
			},
			Played: ($, { outcome }) =>
				PlayOutcome.match(outcome, {
					Opened: ({ instanceId }) =>
						$.run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop)),
					Installing: ({ instanceId, sharedInstanceId }) => {
						const { coreId, server } = $.props
						return $.send(
							Popups,
							AddedPopup.HostedServerInstalled({
								coreId,
								server: { ...server, sharedInstanceId },
								instanceId,
							}),
						).run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop))
					},
					NeedsInstall: ({ share }) => $.evolve({ installing: share }),
					NeedsUpdate: ({ instanceId }) => $.evolve({ updating: instanceId }),
				}),
			NeededMinecraft: ($) => $.evolve({ dialog: 'minecraft' }),
			AcceptedInstall: ($, { share, preview, sandbox }) =>
				$.run(
					InstallShare.make({ source: { _tag: 'Joined', share }, preview, sandbox }).pipe(
						Command.match({
							onSuccess: (instanceId) => Message.Installing({ instanceId }),
							onFailure: (failed) => Message.FailedInstall({ failed }),
						}),
					),
				),
			Installing: ($, { instanceId }) =>
				$.run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop)),
			FailedInstall: ($, { failed }) =>
				$.send(Notifications, shareFailedNotification($.reads.intl, failed)),
			ClosedInstall: ($) => $.evolve({ installing: null }),
			ClosedUpdate: ($, { updated }) => {
				const next = $.evolve({ updating: null })
				return updated ? next.run(playServer($.props)) : next
			},
			ClickedDownload: ($) => {
				const { coreId, server } = $.props
				return $.run(
					DownloadFromCore.make({
						coreId,
						file: { _tag: 'Modpack', serverId: server.serverId },
						name: server.name.replace(/[\\/:*?"<>|]/g, '_'),
						extension: 'mrpack',
					}).pipe(Command.map((transfer) => Message.Downloaded({ transfer }))),
				)
			},
			Downloaded: ($, { transfer }) =>
				transfer._tag === 'Failed'
					? $.send(
							Notifications,
							failure($.reads.intl.formatMessage(messages.downloadFailed), transfer.message),
						)
					: $.model,
			ClickedCopyAddress: ($, { address }) => $.run(CopyJoinAddress.make({ address })),
			CopiedAddress: ($) => $.evolve({ copied: true }).run(EndCopied.make()),
			FailedCopy: ($) => $.model,
			EndedCopied: ($) => $.evolve({ copied: false }),
			ClickedInvite: ($) => {
				const { players } = $.queries
				return $.run(
					PrepareInvites.make({
						coreId: $.props.coreId,
						server: $.props.server,
						players: AsyncResult.isSuccess(players) ? players.value.players.length : 0,
					}).pipe(
						Command.match({
							onSuccess: () => Message.ReadyToInvite(),
							onFailure: ({ reason }) => Message.Failed({ reason }),
						}),
					),
				)
			},
			ReadyToInvite: ($) => $.evolve({ dialog: 'invite' }),
			Opened: ($, { dialog }) => $.evolve({ dialog }),
			ClosedDialog: ($) => $.evolve({ dialog: null }),
			ClosedPush: ($, { pushed }) => {
				const next = $.evolve({ dialog: null })
				return pushed && $.model.dialog === 'pushAndPlay' ? next.run(playServer($.props)) : next
			},
			ClickedRetry: ($) =>
				$.run(
					ReloadPlayers.make({
						coreId: $.props.coreId,
						serverId: $.props.server.serverId,
					}).pipe(Command.map(() => Message.Retried())),
				),
			Retried: ($) => $.model,
			ChangedView: ($, { view }) => $.evolve({ view }),
			ClickedRemove: ($, { user }) => $.evolve({ removing: user }),
			ConfirmedRemove: ($) => {
				const { removing } = $.model
				const { coreId, server } = $.props
				return removing === null
					? $.model
					: $.evolve({ removing: null }).run(
							ChangePlayer.make({ coreId, server, user: removing, remove: true }).pipe(
								Command.match({
									onSuccess: () => Message.Removed(),
									onFailure: ({ reason }) => Message.Failed({ reason }),
								}),
							),
						)
			},
			ClosedRemove: ($) => $.evolve({ removing: null }),
			Removed: ($) => $.model,
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					failure($.reads.intl.formatMessage(commonMessages.errorNotificationTitle), reason),
				),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { coreId, server, isOwner } = h.props
			const { serverId, sharedInstanceId } = server
			const address = joinAddress(server)
			const playing = h.isRunning(PlayServer) || h.isRunning(InstallShare)
			const inviting = h.isRunning(PrepareInvites)
			const busy = playing || inviting || h.props.busy !== undefined
			// Only its owner can share a server, which playing or downloading it needs.
			const locked = busy || (!isOwner && sharedInstanceId === null)
			const ownShare = sharedInstanceId !== null && server.linkedInstance === null
			const { players } = h.queries
			const invited = AsyncResult.isSuccess(players) ? players.value.players : []
			const copyLabel = t(model.copied ? messages.addressCopied : messages.copyAddress)

			const heading = (title: string, description: string) => [
				h.h2.class('m-0 text-xl font-semibold text-contrast').children(title),
				h.p.class('m-0 text-base leading-6 text-primary').children(description),
			]
			const card = h.section.class('card-surface flex flex-col gap-4 rounded-[20px] p-5').children(
				h.div.class('flex flex-col gap-8 md:flex-row md:items-center').children(
					h.div
						.class('flex min-w-0 flex-1 flex-col gap-0.5')
						.children(...heading(t(messages.appTitle), t(messages.appDescription))),
					h.div.class('flex shrink-0 flex-col items-start gap-2').children(
						Button(h, {
							type: 'colored',
							color: 'brand',
							size: 'lg',
							loading: playing,
							disabled: locked,
						})
							.on('click', Message.ClickedPlay())
							.children(PlayIcon(h).attr('aria-hidden', 'true'), t(messages.play)),
					),
				),
				h.div.class('flex flex-col gap-3').children(
					h.div.class('h-px w-full bg-surface-4'),
					h.div
						.class('flex flex-col gap-0.5')
						.children(...heading(t(messages.launcherTitle), t(messages.launcherDescription))),
					h.div.class('flex flex-col gap-2 sm:flex-row sm:items-center').children(
						Button(h, { size: 'lg', loading: h.isRunning(DownloadFromCore), disabled: locked })
							.on('click', Message.ClickedDownload())
							.children(DownloadIcon(h).attr('aria-hidden', 'true'), t(messages.download)),
						address !== null &&
							Tooltip(h, {
								key: 'address',
								text: copyLabel,
								trigger: Button(h, { size: 'lg' })
									.class('w-full !justify-between text-left sm:w-[313px]')
									.attr('aria-label', copyLabel)
									.on('click', Message.ClickedCopyAddress({ address }))
									.children(
										h.span
											.class('min-w-0 truncate text-base font-semibold text-primary')
											.children(address),
										model.copied
											? CheckIcon(h).class('size-5 shrink-0 text-brand').attr('aria-hidden', 'true')
											: ClipboardCopyIcon(h)
													.class('size-5 shrink-0 text-secondary')
													.attr('aria-hidden', 'true'),
									),
							}),
					),
				),
			)

			const table = InvitedPlayersTable(h, {
				intl,
				loading: sharedInstanceId !== null && AsyncResult.isInitial(players),
				rows: invited.map((player) => ({
					id: player.id,
					username: nameOf(player),
					avatarUrl: player.avatarUrl,
					joinedAt: player.joinedAt === null ? null : Date.parse(player.joinedAt),
					lastPlayedAt: player.lastPlayed === null ? null : Date.parse(player.lastPlayed),
					method: player.method,
				})),
				view: model.view,
				canManage: isOwner,
				disabled: busy || h.isRunning(ChangePlayer),
				invitePending: inviting,
				inviteDisabled: busy || playersLeft(invited.length) === 0,
				...(ownShare
					? {
							pushUpdate: Button(h, { type: 'outlined', size: 'lg', disabled: busy })
								.class('min-w-0 flex-1 sm:flex-none')
								.on('click', Message.Opened({ dialog: 'push' }))
								.children(UploadIcon(h).attr('aria-hidden', 'true'), t(messages.pushUpdate)),
						}
					: {}),
				userHref: ({ id }) =>
					AppRoute.User.href({
						params: { user: invited.find((player) => player.id === id)?.username ?? id },
					}),
				onView: (view) => Message.ChangedView({ view }),
				onInvite: Message.ClickedInvite(),
				onRemove: ({ id, username, avatarUrl }) =>
					Message.ClickedRemove({ user: { id, username, displayName: username, avatarUrl } }),
			})

			const pushing = model.dialog === 'push' || model.dialog === 'pushAndPlay'
			return h.div.class('relative flex flex-col gap-6').children(
				card,
				// The backend shows a server's players to its owner only.
				isOwner &&
					h.section.class('flex flex-col gap-3').children(
						h.h1.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.players)),
						AsyncResult.isFailure(players) &&
							Admonition(h, {
								type: 'critical',
								header: t(messages.playersError),
								children: [
									Button(h, {})
										.on('click', Message.ClickedRetry())
										.children(t(commonMessages.retryButton)),
								],
							}),
						table,
					),
				model.dialog === 'invite' &&
					InviteServerPlayersModal(h, {
						key: 'invite',
						props: { coreId, server },
						onEmit: { Closed: () => Message.ClosedDialog() },
					}),
				pushing &&
					PublishModal(h, {
						key: 'push',
						props: {
							instanceId: serverId,
							serverCoreId: null,
							server: {
								coreId,
								running: isUp(server.power),
								before: model.dialog === 'pushAndPlay' ? 'play' : null,
							},
						},
						onEmit: { Closed: ({ pushed }) => Message.ClosedPush({ pushed: pushed !== null }) },
					}),
				model.installing !== null && install(h, model.installing),
				model.updating !== null &&
					UpdateModal(h, {
						key: 'update',
						props: { instanceId: model.updating },
						onEmit: { Closed: ({ updated }) => Message.ClosedUpdate({ updated }) },
					}),
				MinecraftRequiredModal(h, {
					key: 'minecraft',
					props: { open: model.dialog === 'minecraft' },
					onEmit: { Closed: () => Message.ClosedDialog() },
				}),
				ConfirmModal(h, {
					key: 'remove',
					props: {
						open: model.removing !== null,
						title: t(messages.removePlayer),
						description: t(messages.removeDescription, {
							username: model.removing === null ? '' : nameOf(model.removing),
						}),
						proceedLabel: t(messages.removePlayer),
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedRemove(),
						Hide: () => Message.ClosedRemove(),
						AfterHide: () => undefined,
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerPlayers.layer,
				PublishPreview.layer,
				PlayServer.layer,
				InstallShare.layer,
				DownloadFromCore.layer,
				PrepareInvites.layer,
				ReloadPlayers.layer,
				ChangePlayer.layer,
			),
		),
	)

const playServer = ({ coreId, server }: { readonly coreId: string; readonly server: Server }) =>
	PlayServer.make({ coreId, server }).pipe(
		Command.match({
			onSuccess: (outcome) => Message.Played({ outcome }),
			onFailure: (error) =>
				error._tag === 'MinecraftAccountRequired'
					? Message.NeededMinecraft()
					: Message.Failed({ reason: error.reason }),
		}),
	)

const failure = (title: string, text: string) =>
	NotificationChange.Added({ notification: { title, text, type: 'error' } })

/** What installing the server's share brings to this computer. */
const install = (h: Html.H<typeof Message.Type>, share: JoinedShare) =>
	JoinShare(h, {
		key: 'install',
		props: { source: { _tag: 'Joined', share } },
		onEmit: {
			Accepted: ({ preview, sandbox }) => Message.AcceptedInstall({ share, preview, sandbox }),
			Skipped: () => undefined,
			Closed: () => Message.ClosedInstall(),
		},
	})
