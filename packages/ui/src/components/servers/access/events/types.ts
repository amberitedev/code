import type { ActivityUser, Backup } from '@amberite/contracts/core'

import type { Icon } from '../../../../icons/Icon.ts'

export interface AuditActor {
	id: string
	username: string
	avatarUrl?: string
	profilePath?: string
}

export interface AuditWorld {
	id: string
	name: string
}

export interface BaseEventProps {
	action: string
	timestamp: string
	actor: AuditActor
	world: AuditWorld | null
}

export type EventRoute =
	| string
	| {
			path: string
			query?: Record<string, string | undefined>
	  }

export interface EventEntity {
	id: string
	label: string
	secondaryLabel?: string
	to?: EventRoute
	icon?: Icon
	iconUrl?: string | null
	iconShape?: 'circle' | 'square'
	mono?: boolean
	muted?: boolean
	title?: string
}

export interface AuditAddonEventItem {
	addonId: string
	versionId: string
	project: EventEntity
	versionLabel: string
}

export interface AuditBackupEventItem extends EventEntity {
	backupId: string
	found: boolean
}

/** One parsed row. `View` is the event view that draws it, which the event views' port picks. */
export interface ParsedAuditEvent<View = unknown> {
	key: string
	component: View
	props: BaseEventProps & Record<string, unknown>
	searchText: string
}

/** `Archon.Actions.v1.AddonResp`. */
export interface AuditAddon {
	title: string
	slug?: string | null
	icon_url?: string | null
	version?: string | null
}

/** `Archon.Actions.v1.VersionResp`. */
export interface AuditVersion {
	name: string
	version_number?: string | null
}

export interface AuditEventLookups {
	serverId: string
	users: Record<string, ActivityUser>
	addons: Record<string, AuditAddon>
	versions: Record<string, AuditVersion>
	backupById: Map<string, Backup>
}
