import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

export const MODRINTH_API = 'https://api.modrinth.com'

export type PublicApi = {
	/** The live answer, or the one kept from the first time it was asked. */
	readonly get: (url: string) => Promise<Response>
	/** The JSON at a path of Modrinth's API, such as `/v2/project/sodium`. */
	readonly modrinth: <T>(path: string) => Promise<T>
}

type Head = { readonly status: number; readonly type: string }

function toResponse({ status, type }: Head, body: Buffer<ArrayBuffer>): Response {
	const empty = status === 204 || status === 304
	return new Response(empty ? null : body, { status, headers: { 'content-type': type } })
}

/**
 * Reads public APIs without credentials and keeps good answers on disk, so screens show real
 * projects, look the same on every start and work offline.
 */
export function createPublicApi(cacheFolder: string): PublicApi {
	NodeFS.mkdirSync(cacheFolder, { recursive: true })
	const pending = new Map<string, Promise<Response>>()

	const load = async (url: string): Promise<Response> => {
		const name = NodeCrypto.createHash('sha256').update(url).digest('hex').slice(0, 32)
		const file = NodePath.join(cacheFolder, `${name}.answer`)
		if (NodeFS.existsSync(file)) {
			const kept = NodeFS.readFileSync(file)
			const end = kept.indexOf('\n')
			return toResponse(JSON.parse(kept.subarray(0, end).toString()), kept.subarray(end + 1))
		}
		const response = await fetch(url, { headers: { 'user-agent': 'modrinth-app-ui-dev' } })
		const type = response.headers.get('content-type') ?? 'application/octet-stream'
		const head = { status: response.status, type }
		const body = Buffer.from(await response.arrayBuffer())
		// What wants an account always will, and is asked on most pages.
		if (response.ok || response.status === 401) {
			// Renamed into place, since every checkout's server shares this folder.
			const partial = `${file}.${process.pid}`
			NodeFS.writeFileSync(partial, Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), body]))
			NodeFS.renameSync(partial, file)
		}
		return toResponse(head, body)
	}

	const get = async (url: string) => {
		const request = pending.get(url) ?? load(url).finally(() => pending.delete(url))
		pending.set(url, request)
		return (await request).clone()
	}
	return {
		get,
		modrinth: async <T>(path: string) => {
			const response = await get(MODRINTH_API + path)
			if (!response.ok) throw new Error(`Modrinth answered ${response.status} for ${path}`)
			return (await response.json()) as T
		},
	}
}
