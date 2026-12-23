import { env } from 'cloudflare:workers'
import * as Context from 'effect/Context'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'

import type { Account } from './common/auth'
import { Origin } from './common/services'
import type { Env } from './common/types'
import { TicketKey } from './cores/tickets'
import { MojangKeys } from './accounts/proof'
import { answer, isolate, services } from './rpc'
import type { InstanceRow } from './sharing/access'
import { EMPTY_ROOT } from './sharing/pool'
import type { VersionRow } from './sharing/versions'

/** What every query answers: an account, a share it owns and that share's one version, in one. */
const ROW: Account & { locked: number } & InstanceRow & VersionRow = {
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
}

const RESULT = { results: [ROW], success: true, meta: {} }

const answering = (result: object) => {
	const statement = { bind: () => statement, all: async () => result }
	return statement
}
const found = answering(RESULT)
const nothing = answering({ ...RESULT, results: [] })

const BINDINGS = {
	DB: {
		// Asks whether another push is still uploading, which would refuse this one.
		prepare: (sql: string) =>
			sql.startsWith('SELECT 1 FROM shared_instance_versions') ? nothing : found,
		batch: async (statements: unknown[]) => statements.map(() => RESULT),
	} as unknown as D1Database,
	FILES: {
		get: async () => ({}),
		put: async () => ({}),
		delete: async () => {},
	} as unknown as R2Bucket,
}

const HASH = '0'.repeat(64)
const FILES = Array.from({ length: 16 }, (_, index) => ({
	fileName: `mods/warm-${index}.jar`,
	fileType: 'mod',
	fileSize: 1,
	sha1: '0'.repeat(40),
	sha256: HASH,
	object: index.toString(16).padStart(64, '0'),
	objectSize: 17,
}))

/** The calls that do the most: between them they sign in, read, push and sign a ticket. */
const CALLS = [
	['GetCurrentUser', null],
	['GetLatestVersion', { id: 'warm' }],
	['AddVersionFiles', { id: 'warm', versionHash: HASH, batch: 0, files: FILES }],
	[
		'CreateVersion',
		{
			id: 'warm',
			versionHash: EMPTY_ROOT,
			batches: 0,
			content: {
				modrinthIds: [],
				modpackId: null,
				removedFiles: [],
				gameVersion: '1.21.1',
				loader: 'fabric',
				loaderVersion: '',
			},
		},
	],
	...((env as Env).TICKET_KEY ? [['IssueTicket', { id: 'warm' }] as const] : []),
] as const

/**
 * Runs `CALLS` against bindings that are not there, as the isolate starts. Its first calls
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
	for (let round = 0; round < 20; round++)
		for (const [tag, payload] of CALLS) {
			const headers = [['authorization', 'Bearer mra_warm']]
			const call = JSON.stringify({ _tag: 'Request', id: '0', tag, payload, headers })
			const { text } = await answer(context, call, [])
			if (!text.includes('"Success"')) throw new Error(`Warm-up call ${tag} failed: ${text}`)
		}
}
