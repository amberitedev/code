// Every binding of the Worker, named once. `alchemy.run.ts` deploys them, the dev runner and the
// fixtures run the Worker locally with them (`scripts/wrangler-config.ts`), and the API tests start
// Miniflare from them. Plain data the Worker never imports, so Node can load it as it is.

export const worker = {
	main: 'src/index.ts',
	compatibilityDate: '2026-07-14',
	compatibilityFlags: ['nodejs_compat'],
	/**
	 * Served without running the Worker, so they cost no requests. `core/keys.json` is the public
	 * half of the ticket keys; see README.md.
	 */
	assets: 'public',
} as const

/** D1 databases by binding: the local name, and the migrations every stage applies. */
export const databases = { DB: { name: 'accounts', migrations: 'migrations' } } as const

/** R2 buckets by binding, by their local name. */
export const buckets = { FILES: 'shared-files' } as const

/** Durable Object namespaces by binding, with the class `src/index.ts` exports for each. */
export const durableObjects = {
	ACCOUNT_HUB: 'AccountHub',
	CORE_SIGN_IN: 'CoreSignIn',
	CORE_LINK: 'CoreLink',
	PUSH_DESK: 'PushDesk',
} as const
