import { localAccounts } from '@amberite/contracts/app'
import type { ApiCallError } from '@amberite/shared/errors'
import { Context, Effect, Layer } from 'effect'

import { type ContractClient, type Fetch, makeClient, trimBase } from './contract.ts'
import { Boot, isNativeWindow, Local } from './local.ts'

/**
 * How the backend and Cores are fetched: Tauri's HTTP plugin in the App's own window, the page's
 * `fetch` in a tab. The App's local server is always the page's.
 */
export const platformFetch: Fetch = async (url, init) => {
	if (!isNativeWindow()) return fetch(url, init)
	const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http')
	return tauriFetch(url, init)
}

export interface BackendShape extends ContractClient {
	/** Where the backend is, with no trailing slash. Links to the account site start here. */
	readonly base: string
}

/** Our account backend: accounts, friends, shares and the Core list. */
export class Backend extends Context.Service<Backend, BackendShape>()('client-runtime/Backend') {
	/** At `VITE_ACCOUNT_API_URL`, or in a dev build the backend the App's dev config names. */
	static readonly layer = Layer.effect(
		Backend,
		Effect.gen(function* () {
			const boot = yield* Boot
			const local = yield* Local
			const configured =
				import.meta.env.DEV && boot.backend_url
					? boot.backend_url
					: import.meta.env.VITE_ACCOUNT_API_URL || ''
			if (!configured) {
				return yield* Effect.die(
					new Error('No Amberite backend is configured. Build with VITE_ACCOUNT_API_URL set.'),
				)
			}
			return makeBackend({
				base: configured,
				userAgent: `amberite/${boot.version}`,
				session: sessionToken(local),
				fetch: platformFetch,
			})
		}),
	)
}

/** The session of the account signed in, asked of the App on each call that needs it. */
export const sessionToken = (local: ContractClient) =>
	local
		.call(localAccounts.getActiveModrinthAccount)
		.pipe(Effect.map((credentials) => credentials?.session))

export const makeBackend = (options: {
	base: string
	userAgent: string
	session: Effect.Effect<string | undefined, ApiCallError>
	fetch: Fetch
}): BackendShape => {
	const base = trimBase(options.base)
	return {
		...makeClient({
			base: Effect.succeed(base),
			headers: (endpoint) =>
				Effect.gen(function* () {
					const headers: Record<string, string> = { 'User-Agent': options.userAgent }
					const token = endpoint.auth === 'none' ? undefined : yield* options.session
					if (token) headers.Authorization = `Bearer ${token}`
					return headers
				}),
			fetch: options.fetch,
		}),
		base,
	}
}
