/**
 * The engine's contract: what the App and a Core both do to an instance, as one Effect RPC group.
 * Each part lives in `./engine/`, and `EngineRpcs` merges them. Types whose home is a Modrinth
 * crate come from that crate as a package, which `rsfx-codegen rust` writes.
 */

import { ContentRpcs } from './content'
import { EventRpcs } from './events'
import { InstallRpcs } from './installs'
import { InstanceRpcs } from './instances'
import { JavaRpcs } from './java'
import { ModrinthRpcs } from './modrinth'
import { ProcessRpcs } from './processes'
import { SharingRpcs } from './sharing'
import { StoreRpcs } from './store'
import { InstallWorkflowRpcs, WorkflowRpcs } from './workflows'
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
export * from './workflows'
export * from './worlds'

export const EngineRpcs = InstanceRpcs.merge(
	EventRpcs,
	ContentRpcs,
	InstallRpcs,
	SharingRpcs,
	WorldRpcs,
	ProcessRpcs,
	JavaRpcs,
	StoreRpcs,
	ModrinthRpcs,
	InstallWorkflowRpcs,
	WorkflowRpcs,
)
