import type { ModrinthUser } from '@amberite/contracts/engine'
import { Schema } from 'effect'
import { Query } from 'effect/ui'

export type AuthUser = ModrinthUser

export interface AuthState {
	readonly session_token: string | null
	readonly user: AuthUser | null
}

/**
 * Who is signed in to Modrinth, what `injectAuth()` gave. Components declare it in `queries`; the
 * App provides how it is read (`GetAuth.toLayer`). While it loads nobody is signed in, as before.
 */
export class GetAuth extends Query.Service<GetAuth>()('ui/auth/GetAuth', {
	success: Schema.declare(
		(input: unknown): input is AuthState => typeof input === 'object' && input !== null,
	),
	staleTime: 'Infinity',
}) {}
