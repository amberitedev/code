/**
 * The engine's contract: what the App and a Core both do to an instance, as one Effect RPC group.
 * Each part lives in `./engine/`, and `EngineRpcs` merges them. Types whose home is a Modrinth
 * crate come from that crate as a package, which `rsfx-codegen rust` writes.
 */
import { Context, Schema } from 'effect'

import { ContentRpcs } from './content'
import { EventRpcs } from './events'
import { FileRpcs } from './files'
import { InstallRpcs } from './installs'
import { InstanceRpcs } from './instances'
import { JavaRpcs } from './java'
import { LogRpcs } from './logs'
import { ModrinthRpcs } from './modrinth'
import { ProcessRpcs } from './processes'
import { Remote } from './shared'
import { SharingRpcs } from './sharing'
import { StoreRpcs } from './store'
import { WorldRpcs } from './worlds'

export { GameVersion, LoaderVersion, Manifest, VersionGroup } from '@minecraft/meta-manifest'
export {
	ContentType,
	IconBackground,
	IconConfig,
	ResolutionPreferences,
	ResolveContentPlan,
	ResolvedContent,
	SkippedContent,
	SkippedReason,
} from '@modrinth/content-management'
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

/** The tags of the RPCs marked `Remote`, for Rust, whose `import!` carries no RPC annotations. */
export const RemoteRpc = Schema.Literals(
	[...EngineRpcs.requests.values()]
		.filter((rpc) => Context.get(rpc.annotations, Remote))
		.map((rpc) => rpc._tag),
)
