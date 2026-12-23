import { serversOnCores } from '@amberite/client-runtime/instanceList'
import type { ListedCore } from '@amberite/contracts/backend'
import { LinkedInstance } from '@amberite/contracts/core'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'

/** A Core's server that follows an instance through its share. */
export const LinkedServer = Schema.Struct({
	coreId: Schema.String,
	serverId: Schema.String,
	name: Schema.String,
	/** Its Core can be reached now. */
	online: Schema.Boolean,
	players: Schema.Number,
	linked: LinkedInstance,
})
export type LinkedServer = typeof LinkedServer.Type

/** The account's Cores as `AccountCores` last listed them, none while it hasn't. */
export const coresOf = (
	cores: AsyncResult.AsyncResult<ReadonlyArray<ListedCore> | null, unknown>,
): ReadonlyArray<ListedCore> => Option.getOrNull(AsyncResult.value(cores)) ?? []

/** The servers that follow the instance, of what `CoreServers` holds at each Core. */
export const linkedServers = (
	instanceId: string,
	cores: Parameters<typeof coresOf>[0],
	servers: Parameters<typeof serversOnCores>[1],
): ReadonlyArray<LinkedServer> =>
	serversOnCores(coresOf(cores), servers).flatMap(({ coreId, online, server }) =>
		server.linkedInstance?.id === instanceId
			? [
					{
						coreId,
						online,
						serverId: server.serverId,
						name: server.name,
						players: server.players?.length ?? 0,
						linked: server.linkedInstance,
					},
				]
			: [],
	)

/** Whether the server runs something other than `version` of the share. */
export const isBehind = (
	{ linked }: LinkedServer,
	share: { readonly sharedInstanceId: string; readonly latestVersion: number },
) =>
	linked.state === 'failed' ||
	linked.sharedInstanceId !== share.sharedInstanceId ||
	linked.version !== share.latestVersion
