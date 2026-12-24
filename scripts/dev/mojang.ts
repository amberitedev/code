// The dev stack's stand-in for Mojang. It vouches for the Minecraft accounts a fixture made up,
// whose access token is `dev:<id>:<name>`, so a dev App signs in with them the way it does with
// real ones. Real accounts still go to Mojang.

import * as NodeFS from 'node:fs'
import * as NodeHttp from 'node:http'

import { fakeMojang, mojangKey } from '../../apps/backend/tests/mojang.mjs'

/** Starts it. The key at `keyPath` is made once, so a kept backend goes on trusting it. */
export async function startMojang(
	keyPath: string,
): Promise<{ readonly url: string; readonly key: string }> {
	if (!NodeFS.existsSync(keyPath)) NodeFS.writeFileSync(keyPath, mojangKey(), { mode: 0o600 })
	const mojang = fakeMojang(NodeFS.readFileSync(keyPath, 'utf8'))
	// The profile is asked for by id alone, so names come from the tokens seen.
	const names = new Map<string, PromiseWithResolvers<string>>()
	const nameOf = (id: string) => {
		const known = names.get(id) ?? Promise.withResolvers<string>()
		names.set(id, known)
		return known
	}

	const answer = async (request: NodeHttp.IncomingMessage) => {
		const url = new URL(request.url ?? '/', 'http://localhost')
		const now = Date.now()
		if (url.pathname === '/player/certificates') {
			const token = /^Bearer dev:([0-9a-f-]{36}):(.+)$/.exec(request.headers.authorization ?? '')
			if (!token) return undefined
			const [, id = '', name = ''] = token
			nameOf(id.replaceAll('-', '')).resolve(name)
			const { publicKey, expiresAt, signature } = mojang.certificate(id, now + 24 * 3_600_000)
			return {
				keyPair: {
					privateKey: mojang.playerKey,
					publicKey: `-----BEGIN RSA PUBLIC KEY-----\n${publicKey.toString('base64')}\n-----END RSA PUBLIC KEY-----\n`,
				},
				publicKeySignatureV2: signature.toString('base64'),
				expiresAt: new Date(expiresAt).toISOString(),
			}
		}
		const id = /^\/session\/minecraft\/profile\/([0-9a-f]{32})$/.exec(url.pathname)?.[1]
		if (!id) return undefined
		// The App asks for the certificate and the profile at once.
		const name = await nameOf(id).promise
		const { value, signature } = mojang.textures({ id, name }, now)
		return {
			id,
			name,
			properties: [{ name: 'textures', value, signature: signature.toString('base64') }],
		}
	}

	const server = NodeHttp.createServer((request, response) => {
		void answer(request).then((body) => {
			response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
			response.end(JSON.stringify(body ?? {}))
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	server.unref()
	const address = server.address()
	if (address === null || typeof address === 'string')
		throw new Error('No port for the fake Mojang')
	return { url: `http://127.0.0.1:${address.port}`, key: mojang.key }
}
