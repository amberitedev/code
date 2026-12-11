import { describe, expect, it } from 'vite-plus/test'
import { AuthFeature } from '../packages/api-client/src/features/auth'
import { SelfHostedFeature } from '../packages/api-client/src/features/self-hosted'
import { GenericModrinthClient } from '../packages/api-client/src/platform/generic'
import type { RequestContext, RequestOptions } from '../packages/api-client/src/types/request'

/** A request as it leaves the client chain, before the network. */
async function prepared(path: string, options: Partial<RequestOptions> = {}) {
	let preparedRequest: RequestContext | undefined
	const client = new GenericModrinthClient({
		features: [
			new SelfHostedFeature({
				baseUrl: 'http://127.0.0.1:8787',
				token: async () => 'local-session',
			}),
			new AuthFeature({ token: 'local-session' }),
		],
		hooks: {
			onRequest(context) {
				preparedRequest = context
				throw new Error('Request captured before network')
			},
		},
	})
	await expect(client.request(path, { api: 'labrinth', version: 3, ...options })).rejects.toThrow(
		'Request captured before network',
	)
	if (!preparedRequest) throw new Error('Client did not prepare a request')
	return preparedRequest
}

describe('self-hosted requests through the complete client chain', () => {
	it('fails shared instances loudly without an account backend', async () => {
		const client = new GenericModrinthClient({})
		await expect(
			client.request('/instances', { api: 'sharedinstances', version: 1 }),
		).rejects.toThrow('This client has no account backend')
	})

	it('keeps public content and explicit public creator identities on Modrinth without local credentials', async () => {
		for (const [path, options] of [
			['/project/sodium', {}],
			['/search?query=sodium', {}],
			['/version/some-id', {}],
			['/user/some-id/payouts', {}],
			['/user/same-id', { accountSource: 'modrinth' }],
		] as const) {
			const request = await prepared(path, options)
			expect(new URL(request.url).origin).toBe('https://api.modrinth.com')
			expect(new Headers(request.options.headers).has('authorization')).toBe(false)
		}
	})

	it('sends a Core no account token: its own session is added outside the page', async () => {
		const request = await prepared('/servers', {
			api: 'http://127.0.0.1:5000',
			version: 'modrinth/v0',
		})
		expect(request.url).toBe('http://127.0.0.1:5000/modrinth/v0/servers')
		expect(new Headers(request.options.headers).has('authorization')).toBe(false)
	})

	it('rejects report attachments before network while preserving public content images', async () => {
		let reachedNetwork = false
		const client = new GenericModrinthClient({
			features: [
				new SelfHostedFeature({
					baseUrl: 'http://127.0.0.1:8787',
					token: async () => 'local-session',
				}),
			],
			hooks: {
				onRequest() {
					reachedNetwork = true
					throw new Error('Network must not be reached')
				},
			},
		})
		await expect(
			client.labrinth.images_v3.uploadImage(new Blob(['private screenshot']), 'png', {
				context: 'report',
			}).promise,
		).rejects.toThrow('Report attachments are not supported')
		await expect(
			client.request('/image?context=report', { api: 'labrinth', version: 3, method: 'POST' }),
		).rejects.toThrow('Report attachments are not supported')
		expect(reachedNetwork).toBe(false)
		const publicImage = await prepared('/image', {
			method: 'POST',
			params: { context: 'project', project_id: 'public-project' },
		})
		expect(new URL(publicImage.url).origin).toBe('https://api.modrinth.com')
		expect(new Headers(publicImage.options.headers).has('authorization')).toBe(false)
	})
})
