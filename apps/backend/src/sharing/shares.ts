import { D1Client } from '@effect/sql-d1/D1Client'
import { iconConfigJson } from '../common/json'
import { Statement } from 'effect/sql'
import {
	CurrentAccount,
	InvalidInput,
	NotFound,
	type SharedInstance,
	type SharedInstanceSummary,
} from '@amberite/contracts/backend'
import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import * as Effect from 'effect/Effect'
import { SecureRandom } from 'effect/crypto'

import { IMAGE_HEADERS, imageType } from '../common/images'
import { joinedMembers, notifyUsers } from '../common/notifications'
import { all, Bindings, Origin, run } from '../common/services'
import { playersChanged } from '../cores/link'
import type { Handlers } from '../served'
import { type InstanceRow, PLAYERS, iconConfig, now, owned, readable, sharer } from './access'
import { shareReads, sharesFrom, versionKeys } from './pool'
import { cameThrough, coresFollowing, joinAddress } from './servers'

// A share itself: creating, naming, deleting it and its icon, and what it stores.

/**
 * Deletes the instance's manifests that no remaining version row uses. Called after the rows are
 * gone, so it clears everything once the instance itself is deleted. The Cores holding the files
 * learn what to drop at their next storage report.
 */
export const sweepFiles = Effect.fn('sharing.shares.sweepFiles')(function* (id: string) {
	const env = yield* Bindings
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
	const versions = yield* all<{
		version: number
	}>`SELECT version FROM shared_instance_versions WHERE instance_id = ${id}`
	const used = new Set(versions.flatMap((row) => versionKeys(id, row.version)))
	const unused = stored.filter((key) => !used.has(key))
	yield* Effect.promise(async () => {
		if (unused.length) await env.FILES.delete(unused)
		const icons = await env.FILES.list({ prefix: `icons/${id}/` })
		if (icons.objects.length) await env.FILES.delete(icons.objects.map((object) => object.key))
	})
})

export const deleteShare = Effect.fn('sharing.shares.deleteShare')(function* (id: string) {
	const players = yield* all<{
		user_id: string
	}>`SELECT DISTINCT p.user_id FROM ${Statement.literal(PLAYERS)} WHERE s.instance_id = ${id} AND p.joined_at IS NOT NULL`
	const told = new Set([...(yield* joinedMembers(id)), ...players.map((p) => p.user_id)])
	const cores = yield* coresFollowing([id])
	yield* run`DELETE FROM shared_instances WHERE id = ${id}`
	yield* playersChanged(cores)
	yield* notifyUsers([...told], id, 'users')
	yield* sweepFiles(id)
})

export const renameShare = (id: string, name: string) =>
	run`UPDATE shared_instances SET name = ${name} WHERE id = ${id}`

/** Where an uploaded icon is kept in R2. Under the share, so `sweepFiles` clears them with it. */
const iconKey = (share: string, upload: string) => `icons/${share}/${upload}`

/** Replaces the share's icon with an uploaded image's `url` or icon editor `config`, and drops
 * the image it had. */
export const setIcon = Effect.fn('sharing.shares.setIcon')(function* (
	item: InstanceRow,
	url: string | null,
	config: SharedInstance['iconConfig'],
) {
	const env = yield* Bindings
	yield* run`UPDATE shared_instances SET icon = ${url},icon_config = ${config && iconConfigJson(config)} WHERE id = ${item.id}`
	const upload = item.icon?.split('/').pop()
	if (upload) yield* Effect.promise(() => env.FILES.delete(iconKey(item.id, upload)))
})

/** Replaces the share's icon with `image`, served from this backend as the image its bytes are. */
export const uploadIcon = Effect.fn('sharing.shares.uploadIcon')(function* (
	item: InstanceRow,
	image: Uint8Array,
) {
	const env = yield* Bindings
	const contentType = imageType(image)
	if (!contentType)
		return yield* new InvalidInput({ message: 'Icons must be PNG, JPEG, GIF or WebP images' })
	const upload = SecureRandom.uuidV4Unsafe()
	yield* Effect.promise(() =>
		env.FILES.put(iconKey(item.id, upload), image, { httpMetadata: { contentType } }),
	)
	yield* setIcon(item, `${yield* Origin}/v1/icons/${item.id}/${upload}`, null)
})

/** Anyone may fetch an icon, signed in or not: invite previews show it before anyone signs in. */
export const getIcon = Effect.fn('sharing.shares.getIcon')(function* ({
	id,
	upload,
}: {
	id: string
	upload: string
}) {
	const env = yield* Bindings
	const object = yield* Effect.promise(() => env.FILES.get(iconKey(id, upload)))
	if (!object) return yield* NotFound.of('icon')
	return new Response(object.body, {
		headers: {
			'Content-Type': object.httpMetadata?.contentType ?? 'image/png',
			...IMAGE_HEADERS,
		},
	})
})

/** The share `id`, refused unless the caller owns it and may share. */
const ownShare = (id: string) => Effect.flatMap(sharer, (user) => owned(id, user.id))

export const shareHandlers = {
	ListSharedInstances: Effect.fn('sharing.shares.ListSharedInstances')(function* () {
		const user = yield* sharer
		// One query: the version columns copy the manifest's, so no share's manifest is read.
		const rows = yield* all<{
			id: string
			name: string
			icon: string | null
			icon_config: string | null
			owner_id: string
			version: number
			game_version: string
			loader: SharedInstanceSummary['loader']
		}>`SELECT i.id, i.name, i.icon, i.icon_config, i.owner_id, v.version, v.game_version, v.loader
			FROM (SELECT instance_id AS id FROM shared_instance_users WHERE user_id = ${user.id} AND joined_at IS NOT NULL
				UNION SELECT s.instance_id FROM ${Statement.literal(PLAYERS)} WHERE p.user_id = ${user.id} AND p.joined_at IS NOT NULL) a
			JOIN shared_instances i ON i.id = a.id AND i.quarantine = 0
			JOIN shared_instance_versions v ON v.instance_id = i.id AND v.version =
				(SELECT MAX(version) FROM shared_instance_versions WHERE instance_id = i.id AND ready = 1)`
		return rows.map((row): SharedInstanceSummary => ({
			id: row.id,
			name: row.name,
			icon: row.icon,
			iconConfig: iconConfig(row),
			ownerId: row.owner_id,
			version: row.version,
			gameVersion: row.game_version,
			loader: row.loader,
		}))
	}),
	CreateSharedInstance: Effect.fn('sharing.shares.CreateSharedInstance')(function* ({ name }) {
		const user = yield* sharer
		const sql = yield* D1Client
		const instanceId = SecureRandom.uuidV4Unsafe()
		yield* Effect.orDie(
			sql.batch([
				sql`INSERT INTO shared_instances (id,owner_id,name,created) VALUES (${instanceId},${user.id},${name},${now()})`,
				sql`INSERT INTO shared_instance_users (instance_id,user_id,joined_at,join_type) VALUES (${instanceId},${user.id},${now()},'owner')`,
			]),
		)
		return { id: instanceId }
	}),
	GetSharedInstance: Effect.fn('sharing.shares.GetSharedInstance')(function* ({ id }) {
		const user = yield* sharer
		const item = yield* readable(id, user.id)
		const server = yield* cameThrough(item, user.id)
		return {
			name: item.name,
			icon: item.icon,
			iconConfig: iconConfig(item),
			quarantine: item.quarantine === 1,
			installedOnce: item.installed_once === 1,
			// The App adds it to the instance's server list.
			linkedServer: server ? { domain: joinAddress(server), region: '', onlineStatus: null } : null,
		}
	}),
	UpdateSharedInstance: Effect.fn('sharing.shares.UpdateSharedInstance')(function* ({ id, name }) {
		yield* ownShare(id)
		yield* renameShare(id, name)
	}),
	DeleteSharedInstance: Effect.fn('sharing.shares.DeleteSharedInstance')(function* ({ id }) {
		// An owner may always delete their share, barred from sharing or not.
		const user = yield* CurrentAccount
		yield* owned(id, user.id)
		yield* deleteShare(id)
	}),
	SetIcon: Effect.fn('sharing.shares.SetIcon')(function* ({ id, image }) {
		yield* uploadIcon(yield* ownShare(id), image)
	}),
	SetGeneratedIcon: Effect.fn('sharing.shares.SetGeneratedIcon')(function* ({ id, icon }) {
		yield* setIcon(yield* ownShare(id), null, icon)
	}),
	RemoveIcon: Effect.fn('sharing.shares.RemoveIcon')(function* ({ id }) {
		yield* setIcon(yield* ownShare(id), null, null)
	}),
	GetShareStorage: Effect.fn('sharing.shares.GetShareStorage')(function* () {
		const user = yield* CurrentAccount
		const sql = yield* D1Client
		const shares = sharesFrom(...(yield* Effect.orDie(sql.batch(shareReads(sql, user.id)))))
		return {
			used: shares.reduce((sum, share) => sum + share.used, 0),
			allowance: ALLOWANCE_BYTES,
			shares,
		}
	}),
} satisfies Handlers
