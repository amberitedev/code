import type { ModrinthUser } from '@amberite/contracts/engine'
import { Schema } from 'effect'
import { Command, Query } from 'effect/ui'

export type AuthUser = ModrinthUser

export const AuthFlow = Schema.Literals(['sign-in', 'sign-up'])
export type AuthFlow = typeof AuthFlow.Type

export const AuthRequestOptions = Schema.Struct({
	showModal: Schema.optional(Schema.Boolean),
})
export type AuthRequestOptions = typeof AuthRequestOptions.Type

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

/** Starts the host's Modrinth sign-in or sign-up flow (`injectAuth().requestSignIn`). */
export class RequestSignIn extends Command.Service<RequestSignIn>()('ui/auth/RequestSignIn', {
	args: {
		redirectPath: Schema.String,
		flow: Schema.optional(AuthFlow),
		options: Schema.optional(AuthRequestOptions),
	},
}) {}
