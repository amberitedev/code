import { InviteLink } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { ShareMember } from './sharing.ts'

const Invited = Schema.Struct({
	players: Schema.Array(ShareMember),
	/** Every invite link that has not expired. */
	links: Schema.Array(InviteLink),
})

/** The people invited to a server, without its owner, and its invite links. */
export class ServerPlayers extends Query.Service<ServerPlayers>()('sharing/ServerPlayers', {
	args: { coreId: Schema.String, serverId: Schema.String },
	success: Invited,
	error: Schema.String,
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) => (server) =>
				backend.ListPlayers(server).pipe(
					Effect.map(({ users, links }) => ({
						players: users.map(({ joinType, ...player }) => ({
							...player,
							method: joinType === 'link' ? ('link' as const) : ('direct' as const),
						})),
						links: links ?? [],
					})),
					Effect.mapError((error) => error.message),
				),
		),
	)
}

/** The first of a server's links that still lets someone in. */
export const activeLink = (links: ReadonlyArray<InviteLink>) =>
	links.find((link) => link.maxUses === 0 || link.uses < link.maxUses) ?? null

/** Whether someone plays from the server's share, so a push of it reaches them. */
export const someoneJoined = (invited: AsyncResult.AsyncResult<typeof Invited.Type, unknown>) =>
	AsyncResult.isSuccess(invited) && invited.value.players.some((player) => player.joinedAt !== null)
