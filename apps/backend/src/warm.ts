import type { InstanceUser, InviteLink } from '@amberite/contracts/backend'
import { env } from 'cloudflare:workers'
import * as Context from 'effect/Context'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'

import type { AccountRow } from './common/auth'
import type { NotificationRow } from './common/notifications'
import { Origin } from './common/services'
import type { Env } from './common/types'
import type { ListedRow } from './cores'
import { TicketKey } from './cores/tickets'
import { MojangKeys } from './accounts/proof'
import { answer, isolate, services } from './rpc'
import type { InstanceRow } from './sharing/access'
import { EMPTY_ROOT, ENTRY_BYTES, type VersionRow } from './sharing/pool'

/** What every query answers: an account, a share it owns and that share's one version, in one. */
const ROW: AccountRow &
	InstanceRow &
	VersionRow &
	NotificationRow &
	InstanceUser &
	InviteLink & { locked: number; game_version: string; loader: string } = {
	id: 'warm',
	username: 'warm',
	main_minecraft: 'warm',
	display_name: null,
	avatar_url: null,
	bio: null,
	created: '2026-01-01T00:00:00.000Z',
	allow_friend_requests: 1,
	is_dev: 0,
	role: 'developer',
	preferences: '{}',
	session_id: 'warm',
	session_created: '2026-01-01T00:00:00.000Z',
	expires: '9999-01-01T00:00:00.000Z',
	refresh_expires: '9999-01-01T00:00:00.000Z',
	blacklisted: 0,
	locked: 0,
	owner_id: 'warm',
	name: 'warm',
	icon: null,
	icon_config: null,
	quarantine: 0,
	installed_once: 0,
	home: null,
	replica: null,
	core_id: null,
	server_id: null,
	instance_id: 'warm',
	version: 1,
	version_hash: EMPTY_ROOT,
	bytes: 0,
	added: 0,
	ready: 1,
	objects: 0,
	preview: 0,
	game_version: '1.21.1',
	loader: 'fabric',
	displayName: null,
	avatarUrl: null,
	joinedAt: '2026-01-01T00:00:00.000Z',
	joinType: 'owner',
	lastPlayed: null,
	expiration: '9999-01-01T00:00:00.000Z',
	maxUses: 0,
	uses: 0,
	user_id: 'warm',
	body: '{"type":"warm"}',
	read: 0,
}

const CORE: ListedRow = {
	id: 'warm',
	owner_id: 'warm',
	name: 'warm',
	address: 'https://192.0.2.1:16662',
	public_address: null,
	cert_fingerprint: null,
	version: null,
	created: '2026-01-01T00:00:00.000Z',
	last_seen: '2026-01-01T00:00:00.000Z',
}

/** A statement that answers `results`, whatever it asks. */
const answering = (...results: object[]) => {
	const result = { results, success: true, meta: {} }
	const bound = { result, bind: () => bound, all: async () => result }
	return bound
}
const found = answering(ROW)
const core = answering(CORE)
const nothing = answering()

const BINDINGS = {
	DB: {
		prepare: (sql: string) => {
			if (sql.startsWith('SELECT * FROM cores')) return core
			// Asks for a version still uploading, which would refuse this push.
			const uploading = 'SELECT * FROM shared_instance_versions'
			return sql.startsWith(uploading) && sql.includes('ready = 0') ? nothing : found
		},
		batch: async (statements: { result: object }[]) => statements.map(({ result }) => result),
	} as unknown as D1Database,
	FILES: {
		get: async () => ({ body: null, size: 0 }),
		put: async () => ({}),
		delete: async () => {},
	} as unknown as R2Bucket,
	ACCOUNT_HUB: { getByName: () => ({ relay: async () => {} }) } as unknown as Env['ACCOUNT_HUB'],
	CORE_LINK: { getByName: () => ({ order: async () => true }) } as unknown as Env['CORE_LINK'],
}

/** How many files the push has. */
const OBJECTS = 16

/** A push's attachment: what `sharing/versions.ts` reads of it, and an empty preview and manifest. */
const ATTACHMENT = new Uint8Array(OBJECTS * ENTRY_BYTES + 1).fill(1)

/** The calls that do the most: between them they sign in, read, push and sign tickets. */
const calls = async () => {
	const listed = ATTACHMENT.subarray(0, OBJECTS * ENTRY_BYTES)
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', listed))
	const push = {
		id: 'warm',
		base: 1,
		versionHash: Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''),
		objects: OBJECTS,
		preview: 0,
		gameVersion: '1.21.1',
		loader: 'fabric',
		name: 'warm',
	}
	return [
		{ tag: 'GetCurrentUser', payload: null },
		{ tag: 'GetShare', payload: { id: 'warm' } },
		{ tag: 'CreateVersion', payload: push, attachment: ATTACHMENT },
		...((env as Env).TICKET_KEY
			? [{ tag: 'ReachCore', payload: { id: 'warm', dialer: null } }]
			: []),
	]
}

/**
 * Runs `calls` against bindings that are not there, as the isolate starts. Its first calls
 * otherwise pay to compile the code they run, which about doubles their cost, and Workers don't
 * bill the start. Nothing here may do I/O, start a timer or draw a random number.
 */
export async function warmUp() {
	await Effect.runPromise(Context.get(services, MojangKeys))
	const context = isolate({ ...(env as Env), ...BINDINGS }).pipe(
		Context.add(Origin, 'https://warm.invalid'),
		// The one requests use, so the key is imported once and here.
		Context.add(TicketKey, Context.get(services, TicketKey)),
		Context.add(
			SecureRandom.SecureRandom,
			SecureRandom.make((size) => new Uint8Array(size)),
		),
	)
	const made = await calls()
	for (let round = 0; round < 20; round++)
		for (const { tag, payload, attachment } of made) {
			const headers = [['authorization', 'Bearer mra_warm']]
			const call = JSON.stringify({ _tag: 'Request', id: '0', tag, payload, headers })
			const { text } = await answer(context, call, [], attachment)
			if (!text.includes('"Success"')) throw new Error(`Warm-up call ${tag} failed: ${text}`)
		}
}
