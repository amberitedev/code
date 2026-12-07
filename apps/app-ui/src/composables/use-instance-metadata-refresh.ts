import type { InstancePayload } from '@amberite/contracts/engine'
import { Effect, Stream } from 'effect'

import { installJobInstanceId, isInstallJobFinished } from '../helpers/install.ts'
import { ListSyncedPacks } from '../helpers/synced-packs.ts'
import { useAppEvent } from './use-app-event.ts'

const INSTANCE_METADATA_EVENTS = new Set<InstancePayload['event']>([
	'created',
	'synced',
	'edited',
	'removed',
])

/** What an App event makes the instance data read again. */
interface MetadataRefresh {
	/** The synced packs too: an instance synced. */
	readonly syncedPacks: boolean
	/** The content of this instance too: a bulk content update finished. */
	readonly contentOf: string | null
}

/** The refreshes the App's events ask for, in order. */
const metadataRefreshes = Stream.mergeAll(
	[
		useAppEvent('instance').pipe(
			Stream.filter((event) => INSTANCE_METADATA_EVENTS.has(event.event)),
			Stream.map((event): MetadataRefresh => ({
				syncedPacks: event.event === 'synced',
				contentOf: null,
			})),
		),
		useAppEvent('install_job').pipe(
			Stream.filter(
				(job) => job.kind === 'bulk_update_content' && isInstallJobFinished(job.status),
			),
			Stream.map((job) => installJobInstanceId(job)),
			Stream.filter((instanceId) => instanceId !== null),
			Stream.map((instanceId): MetadataRefresh => ({ syncedPacks: true, contentOf: instanceId })),
		),
		useAppEvent('instance_groups_changed').pipe(
			Stream.map((): MetadataRefresh => ({ syncedPacks: false, contentOf: null })),
		),
	],
	{ concurrency: 'unbounded' },
)

const refreshSyncedPacks = Effect.all(
	[
		ListSyncedPacks.invalidate({ type: 'resourcepack' }),
		ListSyncedPacks.invalidate({ type: 'datapack' }),
	],
	{ discard: true },
)

/**
 * Reads the instance list again when the App says instances changed, one refresh at a time. The
 * root runs it as a Subscription that sends nothing:
 * `Subscription.make('instance-metadata', useInstanceMetadataRefresh())`.
 */
export const useInstanceMetadataRefresh = () =>
	metadataRefreshes.pipe(
		Stream.mapEffect(({ syncedPacks }) =>
			Effect.gen(function* () {
				// PORT: pages/instance/query-options.ts (A5): fetch `instanceKeys.list()` fresh and write
				// each instance's `instanceKeys.detail(id)`, and for `contentOf` invalidate
				// `instanceKeys.content`, `contentUpdateCheck` and `linkedContent`. The old refresh joined
				// a list fetch in flight and then fetched again; a stream list query covers both.
				if (syncedPacks) yield* refreshSyncedPacks
			}),
		),
		Stream.drain,
	)
