import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'

import type { GameInstance } from '../../../helpers/types.ts'
import type { UninstalledSharedInstance } from './types.ts'

type Result<A> = AsyncResult.AsyncResult<A, unknown>

/** One `SharedInstanceDetail` entry of a `queryMany`. */
export interface DetailEntry {
	readonly args: { readonly sharedInstanceId: string }
	readonly result: Result<UninstalledSharedInstance | null>
}

/** The shared instances that are installed here, by shared instance id. */
export const installedSharedInstanceIds = (instances: ReadonlyArray<GameInstance>) =>
	new Set(
		instances.flatMap((instance) =>
			instance.shared_instance ? [instance.shared_instance.id] : [],
		),
	)

/**
 * Whether an installed shared instance is missing from the account's list, so the list is out of
 * date: the caller runs `SharedInstanceIds.invalidate` when this turns true.
 */
export const hasUnknownSharedIds = (
	ids: Result<ReadonlyArray<string>>,
	installed: ReadonlySet<string>,
) => {
	if (!AsyncResult.isSuccess(ids)) return false
	return [...installed].some((sharedInstanceId) => !ids.value.includes(sharedInstanceId))
}

/** The account's shared instances that are not installed here. */
export const uninstalledSharedIds = (
	ids: Result<ReadonlyArray<string>>,
	installed: ReadonlySet<string>,
) =>
	[...new Set(Option.getOrElse(AsyncResult.value(ids), () => []))].filter(
		(sharedInstanceId) => !installed.has(sharedInstanceId),
	)

/** The `queryMany` args of `SharedInstanceDetail` for those. Empty while nobody is signed in. */
export const sharedInstanceDetailArgs = (
	userId: string | null,
	uninstalledIds: ReadonlyArray<string>,
) => (userId ? uninstalledIds.map((sharedInstanceId) => ({ userId, sharedInstanceId })) : [])

/**
 * The library's shared instances that are not installed. Until the account's list loads, the ones
 * cached on disk show; then each loaded detail, or its cached summary while it loads. `settled` is
 * once the list and every detail have answered.
 */
export function uninstalledSharedInstances({
	userId,
	cached,
	ids,
	details,
	installed,
}: {
	readonly userId: string | null
	readonly cached: Result<ReadonlyArray<UninstalledSharedInstance>>
	readonly ids: Result<ReadonlyArray<string>>
	readonly details: ReadonlyArray<DetailEntry>
	readonly installed: ReadonlySet<string>
}) {
	const uninstalledIds = uninstalledSharedIds(ids, installed)
	const settled =
		AsyncResult.isSuccess(ids) && !details.some((entry) => AsyncResult.isInitial(entry.result))
	if (!userId) return { sharedInstances: [], uninstalledIds, settled }

	const cachedList = Option.getOrElse(AsyncResult.value(cached), () => [])
	if (!AsyncResult.isSuccess(ids)) {
		return {
			sharedInstances: cachedList.filter((instance) => !installed.has(instance.shared_instance_id)),
			uninstalledIds,
			settled,
		}
	}

	const loaded = new Map(
		details.flatMap((entry) =>
			Option.match(AsyncResult.value(entry.result), {
				onNone: () => [],
				onSome: (instance) => [[entry.args.sharedInstanceId, instance] as const],
			}),
		),
	)
	const cachedById = new Map(cachedList.map((instance) => [instance.shared_instance_id, instance]))
	const sharedInstances = uninstalledIds.flatMap((sharedInstanceId) => {
		const instance = loaded.has(sharedInstanceId)
			? loaded.get(sharedInstanceId)
			: cachedById.get(sharedInstanceId)
		return instance ? [instance] : []
	})
	return { sharedInstances, uninstalledIds, settled }
}
