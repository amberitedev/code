import { Layer } from 'effect'

import { ListServers, RetryCoreServers, WatchCores } from './linked-servers.ts'

export const ServersLayers = Layer.mergeAll(
	ListServers.layer,
	WatchCores.layer,
	RetryCoreServers.layer,
)
