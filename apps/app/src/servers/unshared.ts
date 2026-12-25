import { ServerPlayers, someoneJoined } from '@amberite/client-runtime/queries/serverPlayers'
import { PublishPreview } from '@amberite/client-runtime/queries/sharing'
import type { Server } from '@amberite/contracts/core'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

type Props = { readonly coreId: string; readonly server: Server; readonly isOwner: boolean }

/** The queries `isUnshared` reads: a server's players, and what a push would bring them. */
export const unsharedQueries = {
	players: {
		query: ServerPlayers,
		args: ({ props: { coreId, server, isOwner } }: { readonly props: Props }) =>
			isOwner && server.linkedInstance === null && server.sharedInstanceId !== null
				? { coreId, serverId: server.serverId }
				: undefined,
	},
	preview: {
		query: PublishPreview,
		args: ({
			props: { coreId, server },
			queries,
		}: {
			readonly props: Props
			readonly queries: { readonly players: Parameters<typeof someoneJoined>[0] }
		}) =>
			someoneJoined(queries.players)
				? {
						where: { _tag: 'Core' as const, coreId, name: '' },
						instanceId: server.serverId,
					}
				: undefined,
	},
}

/** Whether the server's own share lacks changes that someone who plays from it is still to get. */
export const isUnshared = (
	preview: AsyncResult.AsyncResult<{ readonly diffs: ReadonlyArray<unknown> } | null, unknown>,
) => AsyncResult.isSuccess(preview) && (preview.value?.diffs.length ?? 0) > 0
