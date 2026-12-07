import { instances } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { instanceIconUrl } from '../library/shared-instances/use-shared-instance-owners.ts'
import { type PushOptions, pushInstanceToServer } from './linked-servers.ts'

// PORT: packages/ui providers/instance-server-source.ts. Once effect-ui declares its capability
// services, the App root provides them as `toLayer(listServerSourceInstances)` and
// `toLayer(pushServerSourceInstance)`.

/** The instances a hosting screen may create or update a server from: installed, not quarantined. */
export const listServerSourceInstances = Effect.map(
	Local,
	(local) => () =>
		Effect.map(local.call(instances.ListInstances), (found) =>
			found
				.filter((instance) => instance.install_stage === 'installed' && !instance.quarantined)
				.map((instance) => {
					const iconUrl = instanceIconUrl(instance.icon_path, local.fileUrl)
					return { id: instance.id, name: instance.name, ...(iconUrl ? { iconUrl } : {}) }
				}),
		),
)

/** Has a server follow one of this App's instances. Fails when the instance is not on this device. */
export const pushServerSourceInstance = Effect.gen(function* () {
	const local = yield* Local
	const push = yield* pushInstanceToServer
	return ({
		serverId,
		instanceId,
		...options
	}: PushOptions & { readonly serverId: string; readonly instanceId: string }) =>
		Effect.gen(function* () {
			const instance = (yield* local.call(instances.ListInstances)).find(
				(candidate) => candidate.id === instanceId,
			)
			if (!instance) {
				return yield* ApiCallError.of(
					404,
					'not_found',
					'This instance is not on this device, so it cannot be pushed from here.',
				)
			}
			yield* push({ id: instance.id, name: instance.name }, serverId, options)
		})
})
