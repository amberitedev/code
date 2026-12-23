import * as NodeCrypto from 'node:crypto'

import { type Commands, route } from '../backend.ts'
import { FRIEND, USER } from './account.ts'

type OfInstance = { instanceId: string }
type Member = { id: string; joined_at: string | null; join_type: 'owner' | 'invite' }
type Invite = { id: string; expiration: string; maxUses: number; uses: number }
type Share = { members: Array<Member>; invites: Array<Invite>; version: number }

/** Shared with or by the account, and not installed: what the library's Cloud tab lists. */
const CLOUD: Readonly<Record<string, { name: string; owner: string }>> = {
	'shared-weekend': { name: 'Weekend adventure', owner: FRIEND.id },
	'shared-old': { name: 'Old laptop', owner: USER.id },
}
/** Any other share is one the account made here itself. */
const cloud = (id: string) => CLOUD[id] ?? { name: 'Shared from here', owner: USER.id }

const WEEK = 7 * 24 * 60 * 60

/** Sharing an instance with friends. `attach` puts what the app shows of it on the instance. */
export function sharingHandlers(attach: (instanceId: string, attachment: object | null) => void) {
	const shares = new Map<string, Share>()

	const update = (id: string, version: number) => {
		const attachment = {
			id: `shared-${id}`,
			role: 'owner',
			manager_id: USER.id,
			linked_user_id: USER.id,
			status: 'up_to_date',
			applied_version: version,
			latest_version: version,
		}
		attach(id, attachment)
		return attachment
	}
	/** Like Modrinth's, the first invite or link is what shares an instance. */
	const shared = (id: string) => {
		const existing = shares.get(id)
		if (existing) return existing
		const owner: Member = { id: USER.id, joined_at: new Date().toISOString(), join_type: 'owner' }
		const share: Share = { members: [owner], invites: [], version: 1 }
		shares.set(id, share)
		update(id, share.version)
		return share
	}
	const users = (id: string) => {
		const members = shares.get(id)?.members ?? []
		return { user_ids: members.map((member) => member.id), users: members }
	}
	const unshare = ({ instanceId }: OfInstance) => {
		shares.delete(instanceId)
		attach(instanceId, null)
	}

	const commands = {
		'plugin:instance|instance_share_can_current_user_use': () => true,
		'plugin:instance|instance_share_get_users': ({ instanceId }: OfInstance) => users(instanceId),
		'plugin:instance|instance_share_invite_users': (
			args: OfInstance & { userIds: ReadonlyArray<string> },
		) => {
			const { members } = shared(args.instanceId)
			for (const id of args.userIds) {
				if (members.some((member) => member.id === id)) continue
				members.push({ id, joined_at: null, join_type: 'invite' })
			}
			return users(args.instanceId)
		},
		'plugin:instance|instance_share_remove_users': (
			args: OfInstance & { userIds: ReadonlyArray<string> },
		) => {
			const share = shared(args.instanceId)
			share.members = share.members.filter(({ id }) => !args.userIds.includes(id))
			return users(args.instanceId)
		},
		'plugin:instance|instance_share_create_invite_link': (
			args: OfInstance & { maxAgeSeconds?: number; maxUses?: number; replaceInviteId?: string },
		) => {
			const share = shared(args.instanceId)
			const expiration = new Date(Date.now() + (args.maxAgeSeconds ?? WEEK) * 1000).toISOString()
			const invite = {
				id: NodeCrypto.randomUUID().slice(0, 8),
				expiration,
				maxUses: args.maxUses ?? 10,
				uses: 0,
			}
			share.invites = share.invites.filter(({ id }) => id !== args.replaceInviteId).concat(invite)
			return { inviteId: invite.id, expiresAt: expiration, maxUses: invite.maxUses }
		},
		'plugin:instance|instance_share_get_invites': ({ instanceId }: OfInstance) =>
			shares.get(instanceId)?.invites ?? [],
		'plugin:instance|instance_share_revoke_invite': (args: OfInstance & { inviteId: string }) => {
			const share = shared(args.instanceId)
			share.invites = share.invites.filter(({ id }) => id !== args.inviteId)
		},
		'plugin:instance|instance_share_get_publish_preview': ({ instanceId }: OfInstance) => {
			const share = shares.get(instanceId)
			if (!share) return null
			return {
				sharedInstanceId: `shared-${instanceId}`,
				latestVersion: share.version,
				diffs: [{ type: 'config_files_updated', configFileCount: 1 }],
				files: [{ path: 'options.txt', size: 21, blocked: false }],
			}
		},
		'plugin:instance|instance_share_publish': ({ instanceId }: OfInstance) => {
			const share = shared(instanceId)
			share.version += 1
			return update(instanceId, share.version)
		},
		'plugin:instance|instance_share_unlink': unshare,
		'plugin:instance|instance_share_unpublish': unshare,
	} satisfies Commands

	const routes = [
		route('GET sharedinstances /v1/instances/limits', () => ({ current: shares.size, max: 10 })),
		route('GET sharedinstances /v1/instances', () => [
			...Object.keys(CLOUD),
			...[...shares.keys()].map((id) => `shared-${id}`),
		]),
		route('GET sharedinstances /v1/instances/:id', ({ id }) => ({
			name: cloud(id).name,
			icon: null,
			icon_config: null,
			quarantine: false,
			quarantine_details: null,
			installed_once: true,
			linked_server: null,
		})),
		route('GET sharedinstances /v1/instances/:id/versions', () => ({
			version: 1,
			modrinth_ids: [],
			ready: true,
			external_files: [],
			modpack_id: null,
			removed_files: [],
			game_version: '1.21.1',
			loader: 'fabric',
			loader_version: '0.16.9',
		})),
		route('GET sharedinstances /v1/instances/:id/users', ({ id }) => ({
			users: [...new Set([cloud(id).owner, USER.id])].map((user) => ({
				id: user,
				joined_at: '2026-01-01T12:00:00Z',
				join_type: user === cloud(id).owner ? 'owner' : 'invite',
				last_played: null,
			})),
		})),
	]
	return { commands, routes }
}
