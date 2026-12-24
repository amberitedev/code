import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import {
	activeLink,
	ServerPlayerLink,
	ServerPlayers,
} from '@amberite/client-runtime/queries/serverPlayers'
import { AccountShareStorage, PublishPreview } from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import { Server } from '@amberite/contracts/core'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { ActionFailed } from '../playing/commands.ts'

/** How many people one server can invite, as the backend's shares allow. */
const MAX_PLAYERS = 50
const LINK_USES = 10
const LINK_SECONDS = 7 * 24 * 60 * 60

export const playersLeft = (players: number) => Math.max(0, MAX_PLAYERS - players)

const failed = Effect.catchCause((cause: Cause.Cause<unknown>) =>
	Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
)

/** The server's first push went out, and its Core has not told the App about it yet. */
const notShared = new ActionFailed({
	reason: 'This server is not shared yet. Try again in a moment.',
})

/** What the backend is told about the server with each invite, for the invited to reach it. */
const followedShare = (coreId: string, server: Server, instanceId: string) => ({
	coreId,
	serverId: server.serverId,
	instanceId,
	name: server.name,
	port: server.net.gamePort,
	outside: server.net.outside,
})

const At = { coreId: Schema.String, server: Server }

/** The id of the share the server's players install, which its first push makes. */
export const ensureShared = Effect.fn('ensureShared')(function* (coreId: string, server: Server) {
	if (server.sharedInstanceId !== null) return server.sharedInstanceId
	if (server.linkedInstance !== null)
		return yield* new ActionFailed({
			reason: 'An owner or editor needs to share this server first.',
		})
	const cores = yield* Cores
	const core = yield* cores.client(coreId)
	const { sharedInstanceId } = yield* core.ShareServer({
		serverId: server.serverId,
		filePaths: [],
		removedPaths: [],
		restart: false,
	})
	return sharedInstanceId
}, Effect.scoped)

/** Invites someone to the server, or takes their invite or access away. It shows right away. */
export class ChangePlayer extends Command.Service<ChangePlayer>()('servers/ChangePlayer', {
	args: { ...At, user: SearchUser, remove: Schema.Boolean },
	error: ActionFailed,
	invalidates: ({ coreId, server: { serverId } }) => [ServerPlayers.entry({ coreId, serverId })],
	optimistic: ({ coreId, server: { serverId }, user, remove }) => [
		ServerPlayers.patch({ coreId, serverId }, (players) =>
			remove
				? players.filter((player) => player.id !== user.id)
				: [...players, { ...user, joinedAt: null, lastPlayed: null, method: 'direct' as const }],
		),
	],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ coreId, server, user, remove }) =>
					Effect.gen(function* () {
						if (remove)
							return yield* backend.RemovePlayers({
								coreId,
								serverId: server.serverId,
								userIds: [user.id],
							})
						if (server.sharedInstanceId === null) return yield* notShared
						const refused = yield* backend.InvitePlayers({
							...followedShare(coreId, server, server.sharedInstanceId),
							userIds: [user.id],
						})
						if (refused.failed.includes(user.id))
							return yield* new ActionFailed({
								reason: "This player's privacy settings do not allow this invitation.",
							})
					}).pipe(failed),
		),
	)
}

/** Reads the server's players again. */
export class ReloadPlayers extends Command.Service<ReloadPlayers>()('servers/ReloadPlayers', {
	args: { coreId: Schema.String, serverId: Schema.String },
	invalidates: (server) => [ServerPlayers.entry(server)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** Readies a server to invite players to: shared, and with an invite link that works. */
export class PrepareInvites extends Command.Service<PrepareInvites>()('servers/PrepareInvites', {
	args: { ...At, players: Schema.Number },
	error: ActionFailed,
	invalidates: ({ coreId, server: { serverId } }) => [
		ServerPlayers.entry({ coreId, serverId }),
		ServerPlayerLink.entry({ coreId, serverId }),
		PublishPreview,
		AccountShareStorage,
	],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const cores = yield* Cores
			return ({ coreId, server, players }) =>
				Effect.gen(function* () {
					const share = yield* ensureShared(coreId, server)
					const { serverId } = server
					const links = yield* backend.ListPlayerLinks({ coreId, serverId })
					const now = DateTime.toEpochMillis(yield* DateTime.now)
					const uses = Math.min(LINK_USES, playersLeft(players))
					if (activeLink(links, now) !== null || uses === 0) return
					yield* backend.CreatePlayerLink({
						...followedShare(coreId, server, share),
						maxAge: LINK_SECONDS,
						maxUses: uses,
					})
				}).pipe(Effect.provideService(Cores, cores), failed)
		}),
	)
}

/** Replaces the server's invite link with one that lasts `maxAge` seconds and takes `maxUses`. */
export class EditPlayerLink extends Command.Service<EditPlayerLink>()('servers/EditPlayerLink', {
	args: { ...At, replaces: Schema.String, maxAge: Schema.Number, maxUses: Schema.Number },
	error: ActionFailed,
	invalidates: ({ coreId, server: { serverId } }) => [ServerPlayerLink.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ coreId, server, replaces, maxAge, maxUses }) =>
					Effect.gen(function* () {
						if (server.sharedInstanceId === null) return yield* notShared
						const { serverId } = server
						const { id } = yield* backend.CreatePlayerLink({
							...followedShare(coreId, server, server.sharedInstanceId),
							maxAge,
							maxUses,
						})
						// Two links that work would let in more people than were asked for.
						yield* backend
							.DeletePlayerLink({ coreId, serverId, inviteId: replaces })
							.pipe(
								Effect.tapError(() =>
									Effect.ignore(backend.DeletePlayerLink({ coreId, serverId, inviteId: id })),
								),
							)
					}).pipe(failed),
		),
	)
}
