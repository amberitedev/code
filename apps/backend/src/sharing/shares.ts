import type { SharedIconConfig, SharedInstanceUpdate } from '@amberite/contracts/schema/backend'
import { ALLOWANCE_BYTES } from '@amberite/contracts/schema/protocol'
import { Effect } from 'effect'
import type { Headers } from 'effect/http'

import { CurrentUser } from '../common/auth'
import { invalid, refuse } from '../common/failure'
import { IMAGE_HEADERS, imageType } from '../common/images'
import { joinedMembers, notifyUsers } from '../common/notifications'
import { Bindings, Db, Origin } from '../common/services'
import type { Handlers } from '../served'
import {
	type InstanceRow,
	PLAYERS,
	iconConfig,
	now,
	owned,
	owner,
	readable,
	sharer,
} from './access'
import { manifestKey, ownerShares } from './pool'
import { cameThrough, joinAddress } from './servers'

// A share itself: creating, naming, deleting it and its icon, and what it stores.

/**
 * Deletes the instance's manifests that no remaining version row uses. Called after the rows are
 * gone, so it clears everything once the instance itself is deleted. The Cores holding the files
 * learn what to drop at their next storage report.
 */
export const sweepFiles = (id: string) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const db = yield* Db
		const stored = yield* Effect.promise(async () => {
			const keys: string[] = []
			let cursor: string | undefined
			do {
				const page = await env.FILES.list({ prefix: `manifests/${id}/`, cursor })
				keys.push(...page.objects.map((object) => object.key))
				cursor = page.truncated ? page.cursor : undefined
			} while (cursor)
			return keys
		})
		const versions = yield* db.all<{ version: number }>(
			'SELECT version FROM shared_instance_versions WHERE instance_id = ?',
			id,
		)
		const used = new Set(versions.map((row) => manifestKey(id, row.version)))
		const unused = stored.filter((key) => !used.has(key))
		yield* Effect.promise(async () => {
			if (unused.length) await env.FILES.delete(unused)
			const icons = await env.FILES.list({ prefix: `icons/${id}/` })
			if (icons.objects.length) await env.FILES.delete(icons.objects.map((object) => object.key))
		})
	})

export const deleteShare = (id: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const players = yield* db.all<{ user_id: string }>(
			`SELECT DISTINCT p.user_id FROM ${PLAYERS} WHERE s.instance_id = ? AND p.joined_at IS NOT NULL`,
			id,
		)
		const told = new Set([...(yield* joinedMembers(id)), ...players.map((p) => p.user_id)])
		yield* db.run('DELETE FROM shared_instances WHERE id = ?', id)
		yield* notifyUsers([...told], id, 'shared_instance_users')
		yield* sweepFiles(id)
	})

export const renameShare = (id: string, update: SharedInstanceUpdate) =>
	Effect.flatMap(Db, (db) =>
		db.run('UPDATE shared_instances SET name = ? WHERE id = ?', update.name, id),
	)

/** Where an uploaded icon is kept in R2. Under the share, so `sweepFiles` clears them with it. */
const iconKey = (share: string, upload: string) => `icons/${share}/${upload}`

/** Replaces the share's icon with an uploaded image's `url` or icon editor `config`, and drops
 * the image it had. */
export const setIcon = (item: InstanceRow, url: string | null, config: SharedIconConfig | null) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const db = yield* Db
		yield* db.run(
			'UPDATE shared_instances SET icon = ?,icon_config = ? WHERE id = ?',
			url,
			config && JSON.stringify(config),
			item.id,
		)
		const upload = item.icon?.split('/').pop()
		if (upload) yield* Effect.promise(() => env.FILES.delete(iconKey(item.id, upload)))
	})

/** Replaces the share's icon with `image`, served from this backend as the image its bytes are. */
export const uploadIcon = (headers: Headers.Headers, item: InstanceRow, image: Uint8Array) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const contentType = imageType(image)
		if (!contentType) return yield* invalid('Icons must be PNG, JPEG, GIF or WebP images')
		const upload = crypto.randomUUID()
		yield* Effect.promise(() =>
			env.FILES.put(iconKey(item.id, upload), image, { httpMetadata: { contentType } }),
		)
		yield* setIcon(item, `${yield* Origin}/v1/icons/${item.id}/${upload}`, null)
	})

/** Anyone may fetch an icon, signed in or not: invite previews show it before anyone signs in. */
export const getIcon = ({ id, upload }: { id: string; upload: string }) =>
	Effect.gen(function* () {
		const env = yield* Bindings
		const object = yield* Effect.promise(() => env.FILES.get(iconKey(id, upload)))
		if (!object) return yield* refuse('icon_not_found', 'Icon was not found')
		return new Response(object.body, {
			headers: {
				'Content-Type': object.httpMetadata?.contentType ?? 'image/png',
				...IMAGE_HEADERS,
			},
		})
	})

/** The share `id`, refused unless the caller owns it. */
const ownShare = (id: string) =>
	Effect.gen(function* () {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		yield* owner(item, user.id)
		return item
	})

export const shareHandlers = {
	ListSharedInstances: ({ user: listed, include_joined }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			if (listed !== undefined && listed !== user.id)
				return yield* refuse('not_own_list', 'Private instance lists belong to their account')
			// The caller's own shares, and with `include_joined` every share they can play too.
			const sql = include_joined
				? `SELECT instance_id FROM shared_instance_users WHERE user_id = ?1 AND joined_at IS NOT NULL UNION SELECT s.instance_id FROM ${PLAYERS} WHERE p.user_id = ?1 AND p.joined_at IS NOT NULL`
				: 'SELECT id AS instance_id FROM shared_instances WHERE owner_id = ?1'
			const rows = yield* db.all<{ instance_id: string }>(sql, user.id)
			return rows.map((row) => row.instance_id)
		}),
	CreateSharedInstance: ({ name }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const db = yield* Db
			const instanceId = crypto.randomUUID()
			yield* db.batch([
				db.prepare(
					'INSERT INTO shared_instances (id,owner_id,name,created) VALUES (?,?,?,?)',
					instanceId,
					user.id,
					name,
					now(),
				),
				db.prepare(
					"INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) VALUES (?,?,?,'owner')",
					instanceId,
					user.id,
					now(),
				),
			])
			return { id: instanceId }
		}),
	GetSharedInstance: ({ id }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			const item = yield* readable(id, user.id)
			const server = yield* cameThrough(item, user.id)
			return {
				name: item.name,
				icon: item.icon,
				icon_config: iconConfig(item),
				quarantine: item.quarantine === 1,
				installed_once: item.installed_once === 1,
				// The App adds it to the instance's server list.
				linked_server: server
					? { domain: joinAddress(server), region: '', online_status: null }
					: null,
			}
		}),
	UpdateSharedInstance: ({ id, ...update }) =>
		Effect.gen(function* () {
			const user = yield* sharer
			yield* owned(id, user.id)
			yield* renameShare(id, update)
		}),
	DeleteSharedInstance: ({ id }) =>
		Effect.gen(function* () {
			// An owner may always delete their share, barred from sharing or not.
			const user = yield* CurrentUser
			yield* owned(id, user.id)
			yield* deleteShare(id)
		}),
	SetIcon: ({ id, image }, { headers }) =>
		Effect.gen(function* () {
			yield* uploadIcon(headers, yield* ownShare(id), image)
		}),
	SetGeneratedIcon: ({ id, ...config }) =>
		Effect.gen(function* () {
			yield* setIcon(yield* ownShare(id), null, config)
		}),
	RemoveIcon: ({ id }) =>
		Effect.gen(function* () {
			yield* setIcon(yield* ownShare(id), null, null)
		}),
	GetShareStorage: () =>
		Effect.gen(function* () {
			const shares = yield* ownerShares((yield* CurrentUser).id)
			return {
				used: shares.reduce((sum, share) => sum + share.used, 0),
				allowance: ALLOWANCE_BYTES,
				shares,
			}
		}),
} satisfies Handlers
