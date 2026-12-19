import type { buckets, databases, durableObjects } from '../bindings'

type Classes = typeof import('../index')

/** What the Worker gets: the bindings `src/bindings.ts` names, variables, and secrets. */
export type Env = { [Binding in keyof typeof databases]: D1Database } & {
	[Binding in keyof typeof buckets]: R2Bucket
} & {
	[Binding in keyof typeof durableObjects]: DurableObjectNamespace<
		InstanceType<Classes[(typeof durableObjects)[Binding]]>
	>
} & {
	LOCAL_DEV?: string
	LOCAL_DEV_SECRET?: string
	CORS_ORIGINS?: string
	/** `true` only in the production Worker, which alone reports errors to Sentry. */
	SENTRY_ENABLED?: string
	/** The Ed25519 JWK tickets are signed with, set with `wrangler secret`. See README.md. */
	TICKET_KEY?: string
}

type WorkerEnv = Env

declare global {
	namespace Cloudflare {
		/** What `env` from `cloudflare:workers` holds. */
		interface Env extends WorkerEnv {}
	}
}

export interface UserRow {
	id: string
	username: string
	email: string
	password_hash: string | null
	email_verified: number
	totp_secret: string | null
	avatar_url: string | null
	bio: string | null
	created: string
	allow_friend_requests: number
	is_dev: number
	role: 'developer' | 'moderator' | 'admin'
	preferences: string
}
