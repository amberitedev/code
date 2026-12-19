import type { AuditActor, AuditWorld, ParsedAuditEvent } from './events/types.ts'

export interface ServerAuditLogEntry<View = unknown> {
	id: string
	actor: AuditActor
	world: AuditWorld | null
	event: ParsedAuditEvent<View>
	timestamp: string
}

export interface ServerAuditLogFilters {
	userId: string | null
	worldId: string | null
}

export interface ServerListingOwner {
	username: string
	avatarUrl?: string
}
