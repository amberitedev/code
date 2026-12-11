/**
 * The engine's contract: what the App and a Core both do to an instance, as one Effect RPC group.
 * Each part lives in `./engine/`, and `EngineRpcs` merges them. Types whose home is a Modrinth
 * crate come from `../generated/`, which that crate's tests write.
 */
import { ContentRpcs } from './content'
import { EventRpcs } from './events'
import { FileRpcs } from './files'
import { InstallRpcs } from './installs'
import { InstanceRpcs } from './instances'
import { JavaRpcs } from './java'
import { LogRpcs } from './logs'
import { ModrinthRpcs } from './modrinth'
import { ProcessRpcs } from './processes'
import { SharingRpcs } from './sharing'
import { StoreRpcs } from './store'
import { WorldRpcs } from './worlds'

export * from '../generated/minecraft-meta-manifest'
export * from '../generated/modrinth-content-management'
export * from './content'
export * from './events'
export * from './files'
export * from './installs'
export * from './instances'
export * from './java'
export * from './logs'
export * from './modrinth'
export * from './processes'
export * from './shared'
export * from './sharing'
export * from './store'
export * from './worlds'

export const EngineRpcs = InstanceRpcs.merge(
	EventRpcs,
	ContentRpcs,
	FileRpcs,
	InstallRpcs,
	SharingRpcs,
	WorldRpcs,
	LogRpcs,
	ProcessRpcs,
	JavaRpcs,
	StoreRpcs,
	ModrinthRpcs,
)
