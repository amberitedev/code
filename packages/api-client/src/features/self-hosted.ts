import { Backend } from '../backend/client'
import { AbstractFeature, type FeatureConfig } from '../core/abstract-feature'
import type { RequestContext } from '../types/request'

export interface SelfHostedConfig extends FeatureConfig {
	baseUrl: string
	token: () => Promise<string | undefined>
}

/** How the client the feature is added to reaches the network. */
export interface BackendPlatform {
	readonly fetch: typeof globalThis.fetch
	readonly headers: () => Promise<Record<string, string>>
}

/**
 * Holds the backend's RPC client and keeps the account session off every REST request, public
 * content and Cores alike: a Core gets this device's own session for it from the platform
 * instead (see `cores.signIn`).
 */
export class SelfHostedFeature extends AbstractFeature {
	declare protected config: SelfHostedConfig
	private platform: BackendPlatform = {
		fetch: (input, init) => fetch(input, init),
		headers: async () => ({}),
	}
	private client?: Backend

	constructor(config: SelfHostedConfig) {
		super(config)
	}

	/** The backend's URL, where upstream's account and shared-instances requests go. */
	get baseUrl(): string {
		return this.config.baseUrl
	}

	/** The backend's RPCs, at this URL, with the account's session. */
	get backend(): Backend {
		return (this.client ??= new Backend({
			url: this.config.baseUrl,
			fetch: this.platform.fetch,
			session: this.config.token,
			headers: this.platform.headers,
		}))
	}

	/** Called by the client this is added to, whose fetch then reaches the backend. */
	usePlatform(platform: BackendPlatform): void {
		this.platform = platform
		this.client = undefined
	}

	async execute<T>(next: () => Promise<T>, context: RequestContext): Promise<T> {
		if (
			context.options.api === 'labrinth' &&
			context.path.split('?')[0] === '/image' &&
			(context.options.params?.context ?? new URL(context.url).searchParams.get('context')) ===
				'report'
		) {
			throw new Error('Report attachments are not supported by this account service yet.')
		}
		context.options.skipAuth = true
		const headers = new Headers(context.options.headers)
		headers.delete('authorization')
		context.options.headers = Object.fromEntries(headers)
		return next()
	}
}
