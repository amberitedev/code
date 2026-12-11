import type { LinkedServer, OnlineStatus } from '@amberite/contracts/backend'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { storageAtom } from '@amberite/effect-ui/composables/use-storage'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import type { GameInstance } from '../../../helpers/types.ts'
import { ensureManagedServerWorldExists, type World } from '../../../helpers/worlds.ts'
import { GetLinkedServer } from './queries.ts'

const LinkedServerMetadata = Schema.Struct({
	sharedInstanceId: Schema.String,
	address: Schema.String,
	region: Schema.optional(Schema.String),
})
type LinkedServerMetadata = typeof LinkedServerMetadata.Type

const LinkedServerCache = Schema.Record(Schema.String, LinkedServerMetadata)
export type LinkedServerCache = typeof LinkedServerCache.Type

/** What is remembered of the server a Play instance joins. A Core names no region. */
export function linkedServerMetadata(
	sharedInstanceId: string,
	address: string,
): LinkedServerMetadata {
	return { sharedInstanceId, address }
}

/** Last known hosting metadata per instance, used while offline or before the linked server loads. */
export const linkedServerCacheAtom = storageAtom('hosting-instance-metadata', LinkedServerCache, {})

/** The cache as a shared key: `reads: { hosting: LinkedServerCacheKey }`. */
export const LinkedServerCacheKey = UiAtom.share(linkedServerCacheAtom, {
	name: 'LinkedServerCache',
})

type Instance = Pick<GameInstance, 'id' | 'shared_instance' | 'install_stage'>

/** The cached metadata of the instance, when it is for the share it is on now. */
const savedFor = (cache: LinkedServerCache, instance: Instance | undefined) => {
	const metadata = instance && cache[instance.id]
	return metadata && metadata.sharedInstanceId === instance.shared_instance?.id
		? metadata
		: undefined
}

/**
 * The args of `GetLinkedServer`, or undefined while it may not be asked: the instance is not
 * shared, the App is offline, or another account than the one it is linked to is signed in.
 * The entry takes `dropPrevious: true`: the old query showed nothing for a new key.
 */
export const linkedServerArgs = (
	instance: Instance | undefined,
	offline: boolean,
	userId: string | null,
) =>
	instance?.shared_instance &&
	!offline &&
	userId &&
	userId === instance.shared_instance.linked_user_id
		? { instanceId: instance.id, sharedInstanceId: instance.shared_instance.id, userId }
		: undefined

type Hosting = AsyncResult.AsyncResult<
	(typeof GetLinkedServer)['success']['Type'],
	(typeof GetLinkedServer)['error']['Type']
>

/** The live linked server of the instance: undefined while unknown, null when it has none. */
const liveServer = (instance: Instance | undefined, userId: string | null, hosting: Hosting) =>
	Option.match(AsyncResult.value(hosting), {
		onNone: () => undefined,
		onSome: (result) =>
			result.instanceId === instance?.id &&
			result.sharedId === instance?.shared_instance?.id &&
			result.userId === userId
				? result.linkedServer
				: undefined,
	})

/**
 * What `useLinkedServer` gave: whether a Play instance joins a hosted server, where, and whether it
 * is up. `hosting` is the `GetLinkedServer` entry (from `linkedServerArgs`), `worlds` the
 * `LinkedServerWorlds` entry (from `linkedServerWorldsArgs`), `cache` the `LinkedServerCacheKey`.
 */
export function linkedServer({
	instance,
	offline,
	userId,
	cache,
	hosting,
	worlds: worldList,
}: {
	readonly instance: Instance | undefined
	readonly offline: boolean
	readonly userId: string | null
	readonly cache: LinkedServerCache
	readonly hosting: Hosting
	readonly worlds: AsyncResult.AsyncResult<ReadonlyArray<World>, unknown>
}) {
	const saved = savedFor(cache, instance)
	const live = liveServer(instance, userId, hosting)
	const canQuery = linkedServerArgs(instance, offline, userId) !== undefined
	const isHostingInstance =
		live !== undefined ? !!live : !!saved || !!instance?.shared_instance?.server_manager_name
	const managerName = instance?.shared_instance?.server_manager_name
	const world = Option.getOrElse(AsyncResult.value(worldList), () => []).find(
		(candidate) => candidate.type === 'server' && candidate.name === managerName,
	)
	return {
		isHostingInstance,
		onlineStatus:
			!canQuery || AsyncResult.isFailure(hosting) ? null : (live?.online_status ?? null),
		region: live !== undefined ? live?.region : saved?.region,
		address:
			live !== undefined
				? live?.domain
				: (saved?.address ?? (world?.type === 'server' ? world.address : undefined)),
		/** Whether `LinkedServerWorlds` should load: the address is known no other way. */
		needsWorlds: isHostingInstance && !saved && instance?.install_stage === 'installed',
	}
}

/** The args of `LinkedServerWorlds`, or undefined when the address is known without them. */
export const linkedServerWorldsArgs = (instance: Instance | undefined, needsWorlds: boolean) =>
	instance && needsWorlds ? { instanceId: instance.id } : undefined

/**
 * Remembers what `GetLinkedServer` answered, for when it cannot be asked: run it from the entry's
 * `onChange` with the instance and its live server (null when it has none). A new address adds the
 * server to the instance's list, as the old watcher did.
 */
export class RememberLinkedServer extends Command.Service<RememberLinkedServer>()(
	'instances/hosting/RememberLinkedServer',
	{
		args: {
			instance: wire<Instance>(),
			server: wire<LinkedServer | null>(),
		},
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const registry = yield* AtomRegistry.AtomRegistry
			const local = yield* Local
			return ({ instance, server }) =>
				Effect.gen(function* () {
					const cache = registry.get(linkedServerCacheAtom)
					if (!server) {
						const { [instance.id]: _, ...rest } = cache
						registry.set(linkedServerCacheAtom, rest)
						return
					}
					const saved = savedFor(cache, instance)
					const sharedInstanceId = instance.shared_instance?.id
					if (!sharedInstanceId) return
					registry.set(linkedServerCacheAtom, {
						...cache,
						[instance.id]: {
							...saved,
							sharedInstanceId,
							address: server.domain,
							region: server.region,
						},
					})
					if (saved?.address === server.domain || instance.install_stage !== 'installed') return
					yield* ensureManagedServerWorldExists(
						instance.id,
						instance.shared_instance?.server_manager_name ?? null,
						server.domain,
					).pipe(Effect.provideService(Local, local))
				})
		}),
	)
}

/**
 * Asks the backend again whether the linked server is up, right before a launch joins it. Null
 * when it cannot be asked or the ask failed. The caller passes the args only while
 * `linkedServerArgs` gives them and the instance hosts.
 */
export class RefreshOnlineStatus extends Command.Service<RefreshOnlineStatus>()(
	'instances/hosting/RefreshOnlineStatus',
	{
		args: {
			instanceId: Schema.String,
			sharedInstanceId: Schema.String,
			userId: Schema.NullOr(Schema.String),
		},
		success: wire<OnlineStatus | null>(),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<GetLinkedServer>(),
			(context) => (args) =>
				GetLinkedServer.invalidate(args).pipe(
					Effect.andThen(GetLinkedServer.get(args)),
					Effect.map((result) => result.linkedServer?.online_status ?? null),
					Effect.orElseSucceed(() => null),
					Effect.provideContext(context),
				),
		),
	)
}
