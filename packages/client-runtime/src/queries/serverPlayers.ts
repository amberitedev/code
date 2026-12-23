import { InviteLink } from '@amberite/contracts/backend'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { ShareMember } from './sharing.ts'

const At = { coreId: Schema.String, serverId: Schema.String }

/** The people invited to a server, without its owner, with their names. */
export class ServerPlayers extends Query.Service<ServerPlayers>()('sharing/ServerPlayers', {
	args: At,
	success: Schema.Array(ShareMember),
	error: Schema.String,
	staleTime: 0,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Backend, (backend) =>
			Effect.fn('ServerPlayers')(
				function* (server: { readonly coreId: string; readonly serverId: string }) {
					const { users } = yield* backend.ListPlayers(server)
					const players = users.filter((user) => user.joinType !== 'owner')
					const profiles =
						players.length === 0
							? []
							: yield* backend.GetUsers({ ids: players.map((player) => player.id) })
					return players.map((player) => {
						const profile = profiles.find((each) => each.id === player.id)
						return {
							id: player.id,
							username: profile?.username ?? player.id,
							avatarUrl: profile?.avatarUrl ?? null,
							joinedAt: player.joinedAt,
							lastPlayed: player.lastPlayed,
							method: player.joinType === 'link' ? ('link' as const) : ('direct' as const),
						}
					})
				},
				Effect.mapError((error) => error.message),
			),
		),
	)
}

/** The first of `links` that someone can still join through. */
export const activeLink = (links: ReadonlyArray<InviteLink>, now: number) =>
	links.find(
		(link) => Date.parse(link.expiration) > now && (link.maxUses === 0 || link.uses < link.maxUses),
	) ?? null

/** The server's invite link that still works, or null. */
export class ServerPlayerLink extends Query.Service<ServerPlayerLink>()(
	'sharing/ServerPlayerLink',
	{ args: At, success: Schema.NullOr(InviteLink), error: Schema.String, staleTime: 0 },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) => (server) =>
				Effect.zipWith(backend.ListPlayerLinks(server), DateTime.now, (links, now) =>
					activeLink(links, DateTime.toEpochMillis(now)),
				).pipe(Effect.mapError((error) => error.message)),
		),
	)
}
