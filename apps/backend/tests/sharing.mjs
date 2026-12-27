import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'

import { client } from './client.mjs'
import { startBackend } from './worker.mjs'

// What the sharing tests share: a backend with accounts and Cores, and the calls of the App
// (`packages/engine/src/api/instance/shared`) and a Core (`apps/core/src/storage.rs`), which make a
// version's bytes. Files never reach the backend: the App sends a manifest of encrypted objects
// and the Core reports which versions it holds.

export const GB = 1024 ** 3
export const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
export const JOINED_AT = '2026-01-01T00:00:00.000Z'
/** What a push carries, as `rpc.ts` makes it. */
export const { bytesOf, content, file, rootOf: root, versionOf } = client
const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync('ed25519')
const TICKET_KEY = JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid: 'test-key' })
export const sha256 = (bytes) => NodeCrypto.createHash('sha256').update(bytes).digest('hex')
export const iconConfig = {
	background: { type: 'color', value: '#c78aff' },
	symbol: 'dusk_block',
}

/** The claims of a ticket, and whether the backend's key signed it. */
export function decode(ticket) {
	const [header, claims, signature] = ticket.split('.')
	return {
		claims: JSON.parse(Buffer.from(claims, 'base64url').toString()),
		valid: NodeCrypto.verify(
			null,
			Buffer.from(`${header}.${claims}`),
			publicKey,
			Buffer.from(signature, 'base64url'),
		),
	}
}

/** A PNG as far as its bytes tell. */
export const png = () =>
	Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), NodeCrypto.randomBytes(56)])

/** Rejects with the contract error `_tag`. */
export const refused = (promise, _tag, message) => NodeAssert.rejects(promise, { _tag }, message)

const parsed = (attachment) => attachment && JSON.parse(Buffer.from(attachment).toString())

/** Opens `webSocket`: `next(match)` takes the first message `match` accepts, waiting for one. */
function inbox(webSocket) {
	const events = []
	const waiting = new Set()
	webSocket.addEventListener('message', (event) => {
		events.push(JSON.parse(event.data))
		for (const check of waiting) check()
	})
	webSocket.accept()
	const next = (match = () => true) =>
		new Promise((resolve) => {
			const check = () => {
				const index = events.findIndex(match)
				if (index < 0) return
				waiting.delete(check)
				resolve(events.splice(index, 1)[0])
			}
			waiting.add(check)
			check()
		})
	return { close: () => webSocket.close(), next }
}

/**
 * A backend where `owner` and `friend` are friends of each other, and `stranger` and `other` of
 * nobody. `owner` has the Core `core` and `other` has `core2`; neither has reported its storage
 * yet, so neither can take a share.
 */
export async function startSharing(name, bindings = {}) {
	const backend = await startBackend(name, { TICKET_KEY, ...bindings })
	const { db, files } = backend
	for (const user of ['owner', 'friend', 'stranger', 'other']) await backend.account(user)
	await db
		.prepare('INSERT INTO friends (user_id,friend_id,accepted,created) VALUES (?,?,1,?)')
		.bind('owner', 'friend', JOINED_AT)
		.run()
	for (const [id, owner, address] of [
		['core', 'owner', 'https://192.168.1.2:16662'],
		['core2', 'other', 'https://192.168.1.3:16662'],
	])
		await db
			.prepare(
				'INSERT INTO cores (id,owner_id,name,address,cert_fingerprint,key_hash,created,last_seen) VALUES (?,?,?,?,?,?,?,?)',
			)
			.bind(id, owner, id, address, 'f'.repeat(64), sha256(`amc_${id}`), JOINED_AT, JOINED_AT)
			.run()

	/** Makes the call `tag` as `user`, a session or a Core key. */
	const call = (tag, payload, user = 'mra_owner') => backend.call(tag, payload, { token: user })
	/** The share as `user` sees it, with its latest version's manifest beside it. */
	const share = async (id, user = 'mra_owner', have) => {
		const { value, attachment } = await backend.exchange(
			'GetShare',
			{ id, ...(have === undefined ? {} : { have }) },
			{ token: user },
		)
		return { ...value, manifest: parsed(attachment) }
	}
	/** The number of the share's latest ready version, which a push builds on. */
	const latestReady = async (id) =>
		(
			await db
				.prepare(
					'SELECT MAX(version) AS version FROM shared_instance_versions WHERE instance_id = ? AND ready = 1',
				)
				.bind(id)
				.first()
		).version ?? 0
	/** Pushes a version of `files`, making the share `id` when it is new. */
	const push = async (
		id,
		external,
		{ user = 'mra_owner', content: overrides, tag = 'CreateVersion', ...options } = {},
	) => {
		const { payload, attachment } = versionOf(external, overrides)
		const base = options.base ?? (await latestReady(id))
		const { value } = await backend.exchange(
			tag,
			{ id, name: 'Proof', ...payload, base, ...options },
			{ token: user, attachment },
		)
		return value
	}
	/** A new share whose first version has `files`. */
	const newShare = async (external = [], options = {}) => {
		const id = NodeCrypto.randomUUID()
		return { id, ...(await push(id, external, options)) }
	}
	/** A Core's storage report: everything it holds, or with `gone` what changed. */
	const report = (core, versions, extra = {}) =>
		call(
			'ReportStorage',
			{
				enabled: true,
				service: false,
				cap: 20 * GB,
				used: versions.reduce((sum, entry) => sum + entry.bytes, 0),
				free: 100 * GB,
				egressCap: 50 * GB,
				egressToday: 0,
				versions,
				...extra,
			},
			`amc_${core}`,
		)
	/** `user`'s main socket, and a wait for a message that `match` accepts. */
	const listen = async (user) => {
		const { webSocket: live } = await backend.fetch('http://local.test/_internal/launcher_socket', {
			headers: { upgrade: 'websocket', authorization: `Bearer mra_${user}` },
		})
		const { close, next } = inbox(live)
		// Connecting sends the whole account and who is online.
		await next((event) => event._tag === 'AccountChanged')
		await next((event) => event._tag === 'FriendStatuses')
		/** Waits to be told that the share's `list` changed. */
		const told = (id, list = 'users') =>
			next(
				(event) =>
					event._tag === 'SharedInstanceChanged' &&
					event.sharedInstanceId === id &&
					event.list === list,
			)
		return { close, next, told }
	}
	/** The link of the Core `core`, which its orders come on. */
	const link = async (core) => {
		const { webSocket } = await backend.fetch('http://local.test/core/link', {
			headers: { upgrade: 'websocket', authorization: `Bearer amc_${core}` },
		})
		return inbox(webSocket)
	}
	return {
		backend,
		db,
		files,
		call,
		share,
		push,
		newShare,
		report,
		listen,
		link,
		/** A link's preview, which anyone may see, with its version's preview beside it. */
		preview: async (id) => {
			const { value, attachment } = await backend.exchange('GetInvite', { id })
			return { ...value, preview: parsed(attachment) }
		},
		/** The versions of the share that R2 keeps. */
		stored: async (id) =>
			(await files.list({ prefix: `manifests/${id}/` })).objects
				.map((object) => Number(object.key.split('/').pop()))
				.sort((a, b) => a - b),
		/** The user's unread invites to the share, which the App shows again at every sign-in. */
		unread: async (user, id) =>
			(
				await db
					.prepare(
						"SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND read = 0 AND json_extract(body,'$.shared_instance_id') = ?",
					)
					.bind(user, id)
					.first()
			).count,
		placed: async (id) => ({
			...(await db
				.prepare('SELECT home, replica FROM shared_instances WHERE id = ?')
				.bind(id)
				.first()),
		}),
		dispose: () => backend.dispose(),
	}
}
