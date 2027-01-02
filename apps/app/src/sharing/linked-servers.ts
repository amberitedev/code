import { serversOnCores, type ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { ListedCore } from '@amberite/contracts/backend'
import { LinkedInstance, type Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'

import { AppRoute } from '../routes.ts'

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

/**
 * Whether the server belongs to the instance: it follows the instance, or the instance was made to
 * play it and follows the server's own share.
 */
const isServerOf = (server: Server, { id, sharedInstance }: Instance) =>
	server.linkedInstance === null
		? server.sharedInstanceId !== null && server.sharedInstanceId === sharedInstance?.id
		: server.linkedInstance.id === id

/** The instance's servers, oldest first, of what `CoreServers` holds at each Core. */
export const serversOf = (
	instance: Instance,
	cores: Parameters<typeof coresOf>[0],
	servers: Parameters<typeof serversOnCores>[1],
): ReadonlyArray<ServerOnCore> =>
	serversOnCores(coresOf(cores), servers)
		.filter(({ server }) => isServerOf(server, instance))
		.toSorted((a, b) => a.server.createdAt.epochMilliseconds - b.server.createdAt.epochMilliseconds)

/** The page an instance opens on: the overview of its servers when it has any, else its content. */
export const instanceHref = (...[instance, ...at]: Parameters<typeof serversOf>) =>
	(serversOf(instance, ...at).length > 0
		? AppRoute.InstanceOverview
		: AppRoute.InstanceContent
	).href({ params: { id: instance.id } })

/** The instance of this computer that the server belongs to. */
export const instanceOfServer = (server: Server, instances: ReadonlyArray<Instance>) =>
	instances.find((instance) => isServerOf(server, instance))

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
