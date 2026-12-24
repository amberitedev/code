import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ServerPlayerLink, ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import type { ShareMember } from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import { Server } from '@amberite/contracts/core'
import type { Friends } from '@amberite/contracts/desktop'
import {
	type InviteFriend,
	InvitePlayersModal,
} from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { AppRoute } from '../../routes.ts'
import { inviteUrl } from '../../sharing/invite-url.ts'
import { ChangePlayer, EditPlayerLink, playersLeft } from '../players.ts'

const messages = defineMessages({
	header: { id: 'servers.play.invite-header', defaultMessage: 'Invite players to {name}' },
	unavailable: {
		id: 'servers.play.invites-unavailable',
		defaultMessage:
			'Invitations are unavailable while an action is in progress or the player limit has been reached.',
	},
	playersError: {
		id: 'servers.play.players-error',
		defaultMessage: 'Could not load invited players',
	},
	playersFailed: {
		id: 'servers.play.invite.failed',
		defaultMessage: 'Could not change the players',
	},
	linkFailed: {
		id: 'servers.play.link.failed',
		defaultMessage: 'Failed to update invite link',
	},
})

/** The friends to invite, then the invited who are not friends, each with where they stand. */
export const candidatesOf = (
	friends: Friends['friends'],
	players: ReadonlyArray<ShareMember>,
): ReadonlyArray<InviteFriend> => {
	const accepted = friends.filter((friend) => friend.accepted)
	const candidate = (
		{ id, username, avatarUrl }: SearchUser,
		online: boolean,
		player: ShareMember | undefined,
	): InviteFriend => ({
		id,
		username,
		avatarUrl,
		online,
		status: player === undefined ? 'available' : player.joinedAt === null ? 'pending' : 'added',
		href: AppRoute.User.href({ params: { user: username } }),
	})
	return [
		...accepted.map(({ userId, username, avatarUrl, presence }) =>
			candidate(
				{ id: userId, username, avatarUrl },
				presence !== null,
				players.find((player) => player.id === userId),
			),
		),
		...players
			.filter((player) => !accepted.some((friend) => friend.userId === player.id))
			.map((player) => candidate(player, false, player)),
	]
}

const Message = UiSchema.TaggedEnum({
	Searched: { query: Schema.String },
	ChangedPlayer: { user: SearchUser, remove: Schema.Boolean },
	ToggledLinkEditor: { open: Schema.Boolean },
	SavedLink: { replaces: Schema.String, maxAge: Schema.Number, maxUses: Schema.Number },
	MadeLink: {},
	Acted: {},
	Failed: { action: Schema.Literals(['players', 'link']), reason: Schema.String },
	Hid: {},
})

const InviteServerPlayersModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Invites players to a server that is shared already: by name, from the friends list, or with a
 * link. The parent draws it while it is wanted and drops it on `Closed`.
 */
export const InviteServerPlayersModalNoDeps = Html.component({
	name: 'InviteServerPlayersModal',
	props: Schema.Struct({ coreId: Schema.String, server: Server }),
	model: Schema.Struct({ query: Schema.String, editingLink: Schema.Boolean }),
	message: Message,
	events: InviteServerPlayersModalEvents,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		players: {
			query: ServerPlayers,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		link: {
			query: ServerPlayerLink,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		people: {
			query: SearchUsers,
			debounce: '250 millis',
			args: ({ model }) => (model.query === '' ? undefined : { query: model.query }),
		},
	},
}).make({
	init: () => ({ query: '', editingLink: false }),
	update: {
		Searched: ($, { query }) => $.evolve({ query }),
		ChangedPlayer: ($, { user, remove }) =>
			$.run(
				ChangePlayer.make({
					coreId: $.props.coreId,
					server: $.props.server,
					user,
					remove,
				}).pipe(
					Command.match({
						onSuccess: () => Message.Acted(),
						onFailure: ({ reason }) => Message.Failed({ action: 'players', reason }),
					}),
				),
			),
		ToggledLinkEditor: ($, { open }) => $.evolve({ editingLink: open }),
		SavedLink: ($, { replaces, maxAge, maxUses }) =>
			$.run(
				EditPlayerLink.make({
					coreId: $.props.coreId,
					server: $.props.server,
					replaces,
					maxAge,
					maxUses,
				}).pipe(
					Command.match({
						onSuccess: () => Message.MadeLink(),
						onFailure: ({ reason }) => Message.Failed({ action: 'link', reason }),
					}),
				),
			),
		MadeLink: ($) => $.evolve({ editingLink: false }),
		Acted: ($) => $.model,
		Failed: ($, { action, reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(
							action === 'link' ? messages.linkFailed : messages.playersFailed,
						),
						text: reason,
						type: 'error',
					},
				}),
			),
		Hid: ($) => $.emit(InviteServerPlayersModalEvents.Closed()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { people } = h.queries
		const { userId, friends } = AsyncResult.isSuccess(h.queries.friends)
			? h.queries.friends.value
			: { userId: null, friends: [] }
		const loaded = h.queries.players
		const players = AsyncResult.isSuccess(loaded) ? loaded.value : []
		const link = AsyncResult.isSuccess(h.queries.link) ? h.queries.link.value : null
		const candidates = candidatesOf(friends, players)
		const known = new Set([userId, ...candidates.map((each) => each.id)])
		// Until it is known who is invited, nobody can be.
		const left = AsyncResult.isSuccess(loaded) ? playersLeft(players.length) : 0
		return InvitePlayersModal(h, {
			key: 'invite',
			props: {
				open: true,
				header: t(messages.header, { name: h.props.server.name }),
				friends: candidates,
				friendsError: AsyncResult.isFailure(loaded)
					? { title: t(messages.playersError), text: causeMessage(loaded.cause) }
					: undefined,
				found:
					AsyncResult.isSuccess(people) && !people.waiting
						? people.value.filter((user) => !known.has(user.id))
						: null,
				canInvite: left > 0 && !h.isRunning(ChangePlayer),
				inviteDisabledMessage: t(messages.unavailable),
				link:
					link === null
						? null
						: {
								url: inviteUrl(link.id),
								expiresAt: Date.parse(link.expiration),
								// Zero lets in anyone there is room for.
								maxUses: link.maxUses === 0 ? left : link.maxUses,
							},
				linkMaxUsesLimit: left,
				editingLink: model.editingLink,
				savingLink: h.isRunning(EditPlayerLink),
			},
			onEmit: {
				Searched: ({ query }) => Message.Searched({ query }),
				Invited: ({ user }) => Message.ChangedPlayer({ user, remove: false }),
				Cancelled: ({ userId }) => {
					const user = players.find((player) => player.id === userId)
					return (
						user &&
						Message.ChangedPlayer({
							user: { id: user.id, username: user.username, avatarUrl: user.avatarUrl },
							remove: true,
						})
					)
				},
				ToggledLinkEditor: ({ open }) => Message.ToggledLinkEditor({ open }),
				SavedLink: ({ maxAgeSeconds, maxUses }) =>
					link === null
						? undefined
						: Message.SavedLink({ replaces: link.id, maxAge: maxAgeSeconds, maxUses }),
				Hide: () => Message.Hid(),
			},
		})
	},
})

export const InviteServerPlayersModal = InviteServerPlayersModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchFriends.layer,
			SearchUsers.layer,
			ServerPlayers.layer,
			ServerPlayerLink.layer,
			ChangePlayer.layer,
			EditPlayerLink.layer,
		),
	),
)
