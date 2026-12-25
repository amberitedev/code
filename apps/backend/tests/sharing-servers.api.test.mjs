import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import { JOINED_AT, content, file, iconConfig, png, refused, startSharing } from './sharing.mjs'

NodeTest.test("a server's players read the share it follows", async () => {
	const sharing = await startSharing('sharing-players')
	try {
		const { backend, call, db, share, push, newShare, listen, unread } = sharing
		const { id } = await newShare([])
		const srv1 = { coreId: 'core', serverId: 'srv1' }
		const server = { instanceId: id, name: 'SMP server', port: 25570, outside: null }
		const friend = await listen('friend')

		// Players of a server read the share it follows without being members, until removed.
		NodeAssert.deepEqual(await call('InvitePlayers', { ...srv1, ...server, userIds: ['friend'] }), {
			failed: [],
		})
		NodeAssert.equal((await share(id, 'mra_friend')).latest.version, 1, 'before accepting')
		NodeAssert.equal(await unread('friend', id), 1)
		const joined = await call('AcceptPendingInvite', { id }, 'mra_friend')
		NodeAssert.equal(await unread('friend', id), 0)
		NodeAssert.deepEqual([joined.joined, joined.users], [true, null], 'they do not see its members')
		// Players join at the Core's last reported address with the server's port.
		NodeAssert.deepEqual(joined.linkedServer, {
			domain: '192.168.1.2:25570',
			region: '',
			onlineStatus: null,
		})
		const domain = async () => (await share(id, 'mra_friend')).linkedServer.domain
		const reach = (address) =>
			db.prepare('UPDATE cores SET public_address = ? WHERE id = ?').bind(address, 'core').run()
		await reach('https://203.0.113.7:16662')
		NodeAssert.equal(await domain(), '203.0.113.7:25570', 'the outside address once reported')
		// The router's port is used while it is on the Core's public IP, and a write without one keeps
		// it. A stale outside on another IP loses to the public address the Core reports.
		const writePlayers = (outside) =>
			call('InvitePlayers', { ...srv1, ...server, outside, userIds: [] })
		await writePlayers({ ip: '203.0.113.7', port: 40000 })
		NodeAssert.equal(await domain(), '203.0.113.7:40000')
		await writePlayers(null)
		NodeAssert.equal(await domain(), '203.0.113.7:40000')
		await writePlayers({ ip: '198.51.100.4', port: 40000 })
		NodeAssert.equal(await domain(), '203.0.113.7:25570')

		// A member by the share's link, and a player by the server's link.
		const members = async () => (await share(id)).users.users.map((user) => user.id)
		const players = async (ref = srv1, user = undefined) => {
			const listed = await call('ListPlayers', ref, user)
			return [listed.users.map((player) => player.id), listed.links?.map((link) => link.id)]
		}
		const shareLink = await call('CreateInvite', { id })
		await call('AcceptInvite', { id, inviteId: shareLink.id }, 'mra_stranger')
		const old = await call('CreatePlayerLink', { ...srv1, ...server })
		const serverLink = await call('CreatePlayerLink', {
			...srv1,
			...server,
			maxUses: 5,
			replaces: old.id,
		})
		await refused(backend.call('GetInvite', { id: old.id }), 'NotFound')
		NodeAssert.deepEqual(
			(await share(id)).users.links.map((link) => link.id),
			[shareLink.id],
			"a server's links are listed with its players",
		)
		await call('AcceptInvite', { id, inviteId: serverLink.id }, 'mra_other')
		NodeAssert.deepEqual(await members(), ['owner', 'stranger'])
		NodeAssert.deepEqual(await players(), [['friend', 'other'], [serverLink.id]])
		// A new version reaches its players and members live, so an open page shows the update.
		const stranger = await listen('stranger')
		await push(id, [])
		await Promise.all([friend.told(id, 'versions'), stranger.told(id, 'versions')])
		stranger.close()

		// Only the Core's owner or the share's owner removes a player; removal ends their access.
		const remove = { ...srv1, userIds: ['friend'] }
		await refused(call('RemovePlayers', remove, 'mra_stranger'), 'Forbidden')
		await call('RemovePlayers', remove)
		await friend.told(id)
		await refused(share(id, 'mra_friend'), 'NotMember')
		// A server's players are told when the share it follows is deleted.
		const closing = await newShare([])
		const srv9 = { coreId: 'core', serverId: 'srv9', ...server, instanceId: closing.id }
		await call('InvitePlayers', { ...srv9, userIds: ['friend'] })
		await call('AcceptPendingInvite', { id: closing.id }, 'mra_friend')
		await call('DeleteSharedInstance', { id: closing.id })
		NodeAssert.equal((await friend.told(closing.id)).summary, null)
		friend.close()

		// A member's server passes the share on to its players only while its owner is a member.
		await call('AcceptInvite', { id, inviteId: shareLink.id }, 'mra_other')
		const srv2 = { coreId: 'core2', serverId: 'srv2' }
		const other = { instanceId: id, name: 'Other SMP', port: 25565, outside: null, maxUses: 5 }
		// Their link takes the place of none but their own server's.
		const memberLink = await call(
			'CreatePlayerLink',
			{ ...srv2, ...other, replaces: shareLink.id },
			'mra_other',
		)
		await backend.call('GetInvite', { id: shareLink.id })
		// Its link shows the server and its owner, not the instance's members.
		const shown = await sharing.preview(memberLink.id)
		NodeAssert.deepEqual(
			[shown.instanceId, shown.instanceName, shown.inviter.id, shown.instanceUsers],
			[id, 'Other SMP', 'other', []],
		)
		await call('AcceptInvite', { id, inviteId: memberLink.id }, 'mra_friend')
		NodeAssert.equal((await share(id, 'mra_friend')).latest.version, 2)
		// The links are the Core owner's to see. The share's owner sees who plays.
		NodeAssert.deepEqual(await players(srv2, 'mra_other'), [['friend'], [memberLink.id]])
		NodeAssert.deepEqual(await players(srv2), [['friend'], undefined])
		// Checked when read: a member whose membership lapses no longer passes it on.
		const setJoined = (value) =>
			db
				.prepare(
					'UPDATE shared_instance_users SET joined_at = ? WHERE instance_id = ? AND user_id = ?',
				)
				.bind(value, id, 'other')
				.run()
		await setJoined(null)
		await refused(share(id, 'mra_friend'), 'NotMember')
		await setJoined(JOINED_AT)
		await share(id, 'mra_friend')
		// Kicking the member drops their server, its players, and its links, and the players are told.
		const player = await listen('friend')
		await call('RemoveInstanceUsers', { id, userIds: ['other'] })
		await player.next((event) => event.account?.shares?.length === 0)
		player.close()
		await refused(share(id, 'mra_friend'), 'NotMember')
		await refused(backend.call('GetInvite', { id: memberLink.id }), 'NotFound')

		// A Core that deletes or unlinks a server drops its players and links.
		await share(id, 'mra_other') // still a player of srv1
		const forget = (shareId) => call('ForgetPlayers', { serverId: 'srv1', shareId }, 'amc_core')
		await forget(null)
		await refused(share(id, 'mra_other'), 'NotMember')
		await refused(backend.call('GetInvite', { id: serverLink.id }), 'NotFound')
		// A server that follows another share drops its players: they were given the old one.
		const rejoin = await call('CreatePlayerLink', { ...srv1, ...server, maxUses: 1 })
		await call('AcceptInvite', { id, inviteId: rejoin.id }, 'mra_other')
		const next = await newShare([])
		await call('InvitePlayers', { ...srv1, ...server, instanceId: next.id, userIds: ['friend'] })
		await refused(share(id, 'mra_other'), 'NotMember')
		// The Core's late forget of the old share keeps the players of the one it follows now.
		await forget(id)
		NodeAssert.deepEqual(await players(), [['friend'], []])
		await forget(next.id)
		NodeAssert.deepEqual(await players(), [[], []])
	} finally {
		await sharing.dispose()
	}
})

NodeTest.test('a Core shares its own server, and follows what its owner may read', async () => {
	const sharing = await startSharing('sharing-core-key')
	try {
		const { backend, call, db, share, push, newShare, listen } = sharing
		const asCore = (tag, payload, core = 'core') => call(tag, payload, `amc_${core}`)
		const created = { name: 'Server', serverId: 'server' }
		const { id } = await asCore('CreateServerShare', created)
		NodeAssert.deepEqual(await asCore('CreateServerShare', created), { id })
		const join = (user, instance = id) =>
			db
				.prepare(
					"INSERT INTO shared_instance_users (instance_id,user_id,join_type,joined_at) VALUES (?,?,'invite',?)",
				)
				.bind(instance, user, JOINED_AT)
				.run()

		// Its owner hears of its members as they would of a share they made.
		const owner = await listen('owner')
		await join('friend')
		await call('RemoveInstanceUsers', { id, userIds: ['friend'] }, 'mra_friend')
		await owner.told(id)

		// The Core names the share and sets its icon with its key, as the owner would.
		const icon = png()
		await asCore('UpdateServerShare', { id, icon: { _tag: 'Image', image: icon } })
		const uploaded = await share(id)
		NodeAssert.deepEqual(
			Buffer.from(await (await backend.fetch(uploaded.icon)).arrayBuffer()),
			icon,
		)
		const drawn = { _tag: 'Generated', config: iconConfig }
		await asCore('UpdateServerShare', { id, name: 'SMP', icon: drawn })
		const renamed = await share(id)
		NodeAssert.deepEqual([renamed.name, renamed.iconConfig], ['SMP', iconConfig])
		NodeAssert.equal((await backend.fetch(uploaded.icon)).status, 404)
		await asCore('UpdateServerShare', { id, icon: { _tag: 'None' } })
		NodeAssert.equal((await share(id)).iconConfig, null)
		// A Core key is no session, and a session is no Core key.
		await refused(call('GetShare', { id }, 'amc_core'), 'InvalidCredentials')
		await refused(call('GetLatestShareVersion', { id }), 'InvalidCredentials')

		// A server's version, which its Core reads back without what only an owner's App gets.
		const asKey = { tag: 'CreateServerShareVersion', user: 'amc_core' }
		await push(id, [], { ...asKey, content: { modpackId: 'PACKVER1' } })
		const read = async (instance, core = 'core') => {
			const { value, attachment } = await backend.exchange(
				'GetLatestShareVersion',
				{ id: instance },
				{ token: `amc_${core}` },
			)
			return { version: value, manifest: JSON.parse(Buffer.from(attachment).toString()) }
		}
		// A server's share is not an install in its owner's list.
		const heard = await owner.told(id, 'versions')
		NodeAssert.equal('summary' in heard, false)
		owner.close()
		const latest = await read(id)
		NodeAssert.deepEqual(latest.version, { version: 1, ready: true })
		NodeAssert.deepEqual(latest.manifest.content, { ...content, modpackId: 'PACKVER1' })

		// A Core picks its own id when it pairs, so a matching core_id is not enough: a share whose
		// owner is not the Core's owner stays out of its reach.
		const moveShare = (core) =>
			db.prepare('UPDATE shared_instances SET core_id = ? WHERE id = ?').bind(core, id).run()
		await moveShare('core2')
		await refused(asCore('UpdateServerShare', { id, name: 'Taken' }, 'core2'), 'Forbidden')
		await refused(asCore('CreateServerShare', created, 'core2'), 'Forbidden')
		// Reading is a member's, so a Core whose owner is not one learns that and stops following.
		await refused(read(id, 'core2'), 'NotMember')
		await moveShare('core')
		// An owner who may not share any more can still delete a share.
		const leaving = await asCore('CreateServerShare', { name: 'Leaving', serverId: 'leaving' })
		await db.prepare('INSERT INTO sharing_blacklist (user_id) VALUES (?)').bind('owner').run()
		await refused(asCore('UpdateServerShare', { id: leaving.id, name: 'Still' }), 'Forbidden')
		await asCore('DeleteServerShare', { id: leaving.id })
		await db.prepare('DELETE FROM sharing_blacklist WHERE user_id = ?').bind('owner').run()

		// A server following a share: the Core reads it as its owner, who must read it now. An
		// invitation still waiting is not enough.
		const followed = await newShare([], { user: 'mra_stranger' })
		await refused(read(followed.id), 'NotMember')
		await db
			.prepare(
				"INSERT INTO shared_instance_users (instance_id,user_id,join_type) VALUES (?,'owner','invite')",
			)
			.bind(followed.id)
			.run()
		await refused(read(followed.id), 'NotMember')
		await db.prepare('DELETE FROM shared_instance_users WHERE user_id = ?').bind('owner').run()
		await join('owner', followed.id)
		NodeAssert.equal((await read(followed.id)).version.version, 1)
		await refused(read(followed.id, 'core2'), 'NotMember')

		// Removing the Core from the account deletes its server-first shares, and tells who read them.
		await join('friend')
		const reader = await listen('friend')
		await call('RemoveCore', { id: 'core' })
		await reader.told(id)
		reader.close()
		await refused(share(id), 'NotFound')
	} finally {
		await sharing.dispose()
	}
})

NodeTest.test('who may be invited, and who may share', async () => {
	const sharing = await startSharing('sharing-people')
	try {
		const { backend, call, db, share, newShare, report, unread } = sharing
		// One invite names many users in one write: the inviter is skipped, someone who blocked them or
		// keeps invites to friends fails, and each invitee is told once, when it is ready.
		for (const user of ['open', 'blocker']) {
			await backend.account(user)
			await db
				.prepare('UPDATE users SET preferences = ? WHERE id = ?')
				.bind(JSON.stringify({ social: { sharedInstancesPrivacy: 'everyone' } }), user)
				.run()
		}
		await db.prepare("INSERT INTO blocks (user_id,blocked_id) VALUES ('blocker','owner')").run()
		await report('core2', [])
		const files = [file('mod.jar', 'mod', 10)]
		const { id, upload } = await newShare(files)
		const { failed } = await call('InviteInstanceUsers', {
			id,
			userIds: ['owner', 'friend', 'open', 'stranger', 'blocker'],
		})
		NodeAssert.deepEqual(failed, ['stranger', 'blocker'])
		const { root, bytes } = JSON.parse(Buffer.from(upload.ticket.split('.')[1], 'base64url'))
		await report('core2', [{ root, bytes }], { gone: [] })
		await call('InviteInstanceUsers', { id, userIds: ['open'] })
		NodeAssert.deepEqual(
			await Promise.all(['friend', 'open', 'stranger'].map((user) => unread(user, id))),
			[1, 1, 0],
		)

		// Making a link drops the share's expired ones.
		const stale = await call('CreateInvite', { id })
		await db
			.prepare("UPDATE shared_instance_invites SET expiration = '2020-01-01' WHERE id = ?")
			.bind(stale.id)
			.run()
		await call('CreateInvite', { id })
		const { n } = await db.prepare('SELECT COUNT(*) AS n FROM shared_instance_invites').first()
		NodeAssert.equal(n, 1)

		// A moderator bars accounts from sharing in one write; a barred account's session is refused
		// on every sharing call and lists no share, and lifting the ban lets it back in.
		await db.prepare("UPDATE users SET role = 'moderator' WHERE id = 'stranger'").run()
		const barred = { userIds: ['friend', 'open'] }
		await call('AcceptPendingInvite', { id }, 'mra_friend')
		await call('BlacklistUsers', barred, 'mra_stranger')
		// Whether an account is barred is for it and moderators to know.
		const isBarred = (userId, user) => call('GetBlacklistStatus', { userId }, user)
		NodeAssert.deepEqual(await isBarred('friend', 'mra_stranger'), { blacklisted: true })
		NodeAssert.deepEqual(await isBarred('friend', 'mra_friend'), { blacklisted: true })
		await refused(isBarred('friend', 'mra_owner'), 'Forbidden')
		for (const user of ['mra_friend', 'mra_open']) await refused(share(id, user), 'Forbidden', user)
		NodeAssert.deepEqual((await call('GetAccount', undefined, 'mra_friend')).shares, [])
		// They can still leave a share.
		await call('RemoveInstanceUsers', { id, userIds: ['friend'] }, 'mra_friend')
		await call('UnblacklistUsers', barred, 'mra_stranger')
		await call('AcceptPendingInvite', { id }, 'mra_open')
		NodeAssert.equal((await share(id, 'mra_open')).joined, true)

		// Whoever is in a share hears of what a moderator does to it, and of its owner leaving.
		const open = await sharing.listen('open')
		const shares = async () =>
			(await open.next((event) => event.account?.shares)).account.shares.map((entry) => entry.id)
		await call('BlacklistUsers', barred, 'mra_stranger')
		NodeAssert.deepEqual(await shares(), [])
		await call('UnblacklistUsers', barred, 'mra_stranger')
		NodeAssert.deepEqual(await shares(), [id])
		await call('DeleteModeratedFile', { id, version: 1, file: 'mod.jar' }, 'mra_stranger')
		NodeAssert.equal((await open.told(id)).summary, null)
		const friend = await sharing.listen('friend')
		await call('DeleteUser', { id: 'owner' })
		await open.told(id)
		await friend.next((event) => event.account?.friends?.length === 0)
		for (const live of [open, friend]) live.close()
	} finally {
		await sharing.dispose()
	}
})
