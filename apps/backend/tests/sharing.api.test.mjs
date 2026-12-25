import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import {
	EMPTY_ROOT,
	GB,
	bytesOf,
	content,
	decode,
	file,
	iconConfig,
	png,
	refused,
	root,
	startSharing,
	versionOf,
} from './sharing.mjs'

NodeTest.test('a share from its first push to its last member', async () => {
	const sharing = await startSharing('sharing-share')
	try {
		const { backend, call, db, files, share, push, newShare, report, unread, stored } = sharing

		// The first push makes the share, named and with its icon. Without files it needs no Core and
		// is ready at once, and sent again it makes no second share.
		const icon = png()
		const first = await newShare([], { name: 'Proof pack', icon: { _tag: 'Image', image: icon } })
		NodeAssert.deepEqual([first.version, first.ready, first.upload], [1, true, undefined])
		const { id } = first
		await refused(push(id, [], { base: 0 }), 'Conflict')
		const made = await share(id)
		NodeAssert.deepEqual([made.name, made.ownerId, made.joined], ['Proof pack', 'owner', true])
		NodeAssert.equal(made.installedOnce, false)
		NodeAssert.equal(made.linkedServer, null)
		NodeAssert.equal(made.iconConfig, null, 'an uploaded image has no icon editor settings')
		NodeAssert.deepEqual(made.latest, { version: 1, ready: true, reports: { content: 0 } })
		NodeAssert.deepEqual(made.manifest, { content, versionHash: EMPTY_ROOT, externalFiles: [] })
		NodeAssert.equal((await share(id, 'mra_owner', 1)).manifest, null, 'the caller has it')
		// A share only its owner's push can make.
		await refused(push(id, [], { user: 'mra_friend' }), 'Forbidden')
		await refused(push('not-a-uuid', []), 'NotFound')

		// An icon is served as the image its bytes are. One made in the icon editor is only its
		// settings, and replaces the uploaded image.
		const image = await backend.fetch(made.icon)
		NodeAssert.equal(image.headers.get('content-type'), 'image/png')
		NodeAssert.equal(image.headers.get('x-content-type-options'), 'nosniff')
		NodeAssert.deepEqual(Buffer.from(await image.arrayBuffer()), icon)
		const script = new TextEncoder().encode('<script>alert(1)</script>')
		await refused(
			call('UpdateShare', { id, icon: { _tag: 'Image', image: script } }),
			'InvalidInput',
		)
		await call('UpdateShare', { id, icon: { _tag: 'Generated', config: iconConfig } })
		const drawn = await share(id)
		NodeAssert.deepEqual(
			[drawn.name, drawn.icon, drawn.iconConfig],
			['Proof pack', null, iconConfig],
		)
		NodeAssert.equal((await backend.fetch(made.icon)).status, 404, 'the replaced image is gone')
		NodeAssert.equal((await files.list({ prefix: `icons/${id}/` })).objects.length, 0)

		// Inviting a batch invites those who accept invitations and names the rest. The answer is who
		// the share is shared with now, so the App reads nothing after.
		const friend = await sharing.listen('friend')
		await call('EditUser', { id: 'owner', displayName: 'The Owner' })
		const invited = await call('InviteInstanceUsers', { id, userIds: ['friend', 'stranger'] })
		NodeAssert.deepEqual(invited.failed, ['stranger'])
		NodeAssert.deepEqual(
			invited.users.users.map(({ username, joinedAt }) => [username, joinedAt === null]),
			[
				['friend', true],
				['owner', false],
			],
		)
		const { notification } = await friend.next((event) => event._tag === 'Notified')
		NodeAssert.equal(notification.body.shared_instance_name, 'Proof pack')
		NodeAssert.equal(notification.body.invited_by_username, 'owner')
		NodeAssert.equal(notification.body.invited_by_display_name, 'The Owner')

		// An invite link previews the share without signing in. A new one can replace it.
		const old = await call('CreateInvite', { id })
		const link = await call('CreateInvite', { id, replaces: old.id })
		NodeAssert.deepEqual(
			link.users.links.map((entry) => entry.id),
			[link.id],
		)
		await refused(sharing.preview(old.id), 'NotFound')
		const plain = await sharing.preview(link.id)
		NodeAssert.deepEqual(plain.inviter, { id: 'owner', name: 'The Owner', avatar: null })
		NodeAssert.deepEqual([plain.version, plain.preview], [1, { content, files: [] }])

		// A version with files needs a Core. None has reported storage yet.
		const jar = file('private-mod.jar', 'mod', 300_000)
		const config = file('config/private-mod/client.toml', 'config', 20)
		await refused(push(id, [jar, config]), 'NoStorage')
		// A refused icon leaves nothing behind for the next push to wait on.
		const scripted = { icon: { _tag: 'Image', image: script } }
		await refused(push(id, [], scripted), 'InvalidInput')
		NodeAssert.deepEqual(await report('core2', []), { drop: [], pull: [] })

		// The push: the backend keeps the manifest, picks another person's Core, and hands out a
		// store ticket. Nothing is ready until the Core confirms.
		const second = await push(id, [jar, config], { name: 'Renamed' })
		const held = { root: root([jar, config]), bytes: bytesOf([jar, config]) }
		NodeAssert.deepEqual([second.version, second.ready], [2, false])
		NodeAssert.equal(second.upload.core.id, 'core2')
		NodeAssert.equal(second.upload.core.certFingerprint, 'f'.repeat(64))
		const store = decode(second.upload.ticket)
		NodeAssert.ok(store.valid)
		NodeAssert.equal(Date.parse(second.upload.expires), store.claims.exp * 1000)
		NodeAssert.partialDeepStrictEqual(store.claims, { kind: 'store', aud: 'core2', ...held })
		NodeAssert.equal(store.claims.exp - store.claims.iat, 3600)
		NodeAssert.deepEqual(await stored(id), [1, 2])
		NodeAssert.deepEqual(await sharing.placed(id), { home: 'core2', replica: null })

		// The App previews what an invite installs before it is accepted. Joining answers the
		// invitation, and with the share itself.
		const pending = await share(id, 'mra_friend')
		NodeAssert.deepEqual([pending.joined, pending.users, pending.latest.version], [false, null, 1])
		NodeAssert.equal(await unread('friend', id), 1)
		const joined = await call('AcceptPendingInvite', { id }, 'mra_friend')
		NodeAssert.deepEqual([joined.joined, joined.name, joined.latest.version], [true, 'Renamed', 1])
		NodeAssert.equal(joined.latest.reports, undefined)
		NodeAssert.equal(await unread('friend', id), 0)
		NodeAssert.equal((await share(id)).installedOnce, true)
		// The Library's Install cards: each share a member can install, as of its latest ready
		// version. The member's Apps are sent the list as it changes.
		const card = {
			id,
			name: 'Renamed',
			icon: null,
			iconConfig,
			ownerId: 'owner',
			version: 1,
			gameVersion: content.gameVersion,
			loader: content.loader,
		}
		const { account } = await friend.next((event) => event.account?.shares)
		NodeAssert.deepEqual(account, { shares: [card] })
		const listed = async (user) => (await call('GetAccount', undefined, user)).shares
		NodeAssert.deepEqual(await listed('mra_owner'), [card])
		NodeAssert.deepEqual(await listed('mra_stranger'), [])

		// Pushing the same files again resumes the upload; other files wait for it.
		const resumed = await push(id, [jar, config])
		NodeAssert.equal(resumed.version, 2)
		NodeAssert.notEqual(resumed.upload.ticket, second.upload.ticket)
		await refused(push(id, [jar]), 'PushInFlight')
		// An upload abandoned for an hour gives way to the next push.
		await db
			.prepare("UPDATE shared_instance_versions SET created = '2020-01-01' WHERE version = 2")
			.run()
		NodeAssert.equal((await push(id, [jar, config])).version, 2)

		// The Core confirms, with only what is new to it: the version is ready, members are told, and
		// get holders and a fetch ticket.
		NodeAssert.deepEqual(await report('core2', [held], { gone: [] }), { drop: [], pull: [] })
		const { summary } = await friend.told(id, 'versions')
		NodeAssert.deepEqual([summary.version, summary.name], [2, 'Proof'])
		const latest = await share(id, 'mra_friend')
		NodeAssert.deepEqual([latest.latest.version, latest.latest.ready], [2, true])
		NodeAssert.deepEqual(latest.manifest, {
			content,
			versionHash: held.root,
			externalFiles: [jar, config],
		})
		NodeAssert.deepEqual(
			latest.latest.download.holders.map((core) => core.id),
			['core2'],
		)
		const fetched = decode(latest.latest.download.ticket)
		NodeAssert.ok(fetched.valid)
		NodeAssert.partialDeepStrictEqual(fetched.claims, {
			kind: 'fetch',
			aud: ['core2'],
			root: held.root,
		})
		NodeAssert.equal(fetched.claims.exp - fetched.claims.iat, 6 * 3600)
		await refused(share(id, 'mra_stranger'), 'NotMember')

		// The preview shows the ready version, but never file keys or pool access.
		const shown = await sharing.preview(link.id)
		NodeAssert.equal(shown.version, 2)
		NodeAssert.deepEqual(shown.preview.files, [
			{ fileName: jar.fileName, fileType: 'mod' },
			{ fileName: config.fileName, fileType: 'config' },
		])
		NodeAssert.doesNotMatch(JSON.stringify(shown), /ticket|key/)

		// A member reports broken files; the owner sees it and nobody else.
		const broken = { id, version: 2, coreId: 'core', kind: 'content' }
		await call('ReportVersion', broken, 'mra_friend')
		await call('ReportVersion', broken, 'mra_friend')
		NodeAssert.deepEqual((await share(id)).latest.reports, { content: 1 })

		// What a push says of its bytes has to be so.
		const changed = [file('other.jar', 'mod', 1)]
		const { payload, attachment } = versionOf(changed)
		const next = { id, name: 'Proof', base: 2, ...payload }
		const send = (fields, bytes = attachment) =>
			backend.exchange(
				'CreateVersion',
				{ ...next, ...fields },
				{ token: 'mra_owner', attachment: bytes },
			)
		await refused(send({ versionHash: held.root }), 'InvalidInput')
		await refused(send({}, attachment.subarray(0, 36)), 'InvalidInput')
		await refused(call('CreateVersion', next), 'InvalidInput', 'without its bytes')
		await refused(push(id, [file('huge.jar', 'mod', GB)]), 'LimitReached')
		await refused(push(id, changed, { base: 1 }), 'Conflict', 'another device pushed since')

		// Leaving and removal revoke access, and the App is told at once.
		const left = await call('RemoveInstanceUsers', { id, userIds: ['friend'] })
		NodeAssert.deepEqual(
			left.users.map((user) => user.id),
			['owner'],
		)
		await friend.told(id)
		await friend.next(
			(event) => event._tag === 'AccountChanged' && event.account.shares?.length === 0,
		)
		await refused(share(id, 'mra_friend'), 'NotMember')
		NodeAssert.equal((await share(id)).installedOnce, true, 'after its last friend leaves')
		const byLink = await call('AcceptInvite', { id, inviteId: link.id }, 'mra_friend')
		NodeAssert.equal(byLink.joined, true)
		NodeAssert.equal(
			await call('RemoveInstanceUsers', { id, userIds: ['friend'] }, 'mra_friend'),
			null,
		)

		// A quarantined share shows no version and cannot be installed.
		await db.prepare('UPDATE shared_instances SET quarantine = 1 WHERE id = ?').bind(id).run()
		const { version, preview } = await sharing.preview(link.id)
		NodeAssert.deepEqual([version, preview], [null, null])
		NodeAssert.deepEqual([(await share(id)).latest, await listed('mra_owner')], [null, []])

		// Deleting a share removes all it stored, and its members are told.
		await call('DeleteSharedInstance', { id })
		NodeAssert.deepEqual(await stored(id), [])
		await refused(share(id), 'NotFound')
		const gone = await newShare([], { icon: { _tag: 'Image', image: png() } })
		await call('InviteInstanceUsers', { id: gone.id, userIds: ['friend'] })
		await call('AcceptPendingInvite', { id: gone.id }, 'mra_friend')
		await call('DeleteSharedInstance', { id: gone.id })
		NodeAssert.equal((await friend.told(gone.id)).summary, null)
		NodeAssert.equal((await files.list()).objects.length, 0)
		friend.close()

		// An invitation waits until there is something to install.
		const waiting = await newShare([jar])
		await call('InviteInstanceUsers', { id: waiting.id, userIds: ['friend'] })
		NodeAssert.equal(await unread('friend', waiting.id), 0)
		await report('core2', [{ root: root([jar]), bytes: bytesOf([jar]) }], { gone: [] })
		NodeAssert.equal(await unread('friend', waiting.id), 1)
		// Declining, or joining by link instead, answers the invitation too.
		await call('DeclinePendingInvite', { id: waiting.id }, 'mra_friend')
		NodeAssert.equal(await unread('friend', waiting.id), 0)
		await call('InviteInstanceUsers', { id: waiting.id, userIds: ['friend'] })
		const { id: inviteId } = await call('CreateInvite', { id: waiting.id })
		await call('AcceptInvite', { id: waiting.id, inviteId }, 'mra_friend')
		NodeAssert.equal(await unread('friend', waiting.id), 0)
	} finally {
		await sharing.dispose()
	}
})

NodeTest.test('where versions live, and what they use', async () => {
	const sharing = await startSharing('sharing-storage')
	try {
		const { call, db, share, push, newShare, report, stored, placed } = sharing
		await report('core2', [])

		// An unchanged file keeps its object. Five versions are kept, files included: the sixth ready
		// version prunes the first, and the Core that confirmed it is told to drop that one's files.
		const jar = file('mod.jar', 'mod', 300_000)
		const pushed = []
		let first
		let id
		for (let version = 1; version <= 6; version++) {
			const files = [jar, file('config/a.toml', 'config', 30 + version)]
			if (id) await push(id, files)
			else ({ id } = await newShare(files))
			first ??= files
			pushed.push(root(files))
			const answer = await report('core2', [{ root: pushed.at(-1), bytes: 1 }], { gone: [] })
			NodeAssert.deepEqual(answer, { drop: version > 5 ? [pushed[0]] : [], pull: [] })
		}
		NodeAssert.deepEqual(await stored(id), [2, 3, 4, 5, 6])
		// Files a Core was told to drop are uploaded again when they are pushed again.
		const again = await newShare(first)
		NodeAssert.equal(again.ready, false)
		await call('DeleteSharedInstance', { id: again.id })
		// A full report settles what a Core missed.
		const all = pushed.map((root) => ({ root, bytes: 1 }))
		NodeAssert.deepEqual((await report('core2', all)).drop, [pushed[0]])
		NodeAssert.deepEqual((await report('core2', all.slice(1))).drop, [])

		// A home that already holds the exact objects makes a version ready at once.
		const current = await share(id)
		const same = await push(id, current.manifest.externalFiles)
		NodeAssert.deepEqual([same.version, same.ready], [7, true])

		// A replica is told to pull the kept versions it lacks from the home. Versions 6 and 7 have
		// the same files, so that is one root.
		await db.prepare('UPDATE shared_instances SET replica = ? WHERE id = ?').bind('core', id).run()
		const { pull } = await report('core', [])
		NodeAssert.deepEqual(pull.map((order) => order.root).sort(), pushed.slice(2).sort())
		const order = decode(pull.find(({ root }) => root === pushed[5]).ticket)
		NodeAssert.ok(order.valid)
		NodeAssert.partialDeepStrictEqual(order.claims, { kind: 'pull', aud: 'core' })
		NodeAssert.partialDeepStrictEqual(order.claims.source.core, {
			id: 'core2',
			certFingerprint: 'f'.repeat(64),
		})
		NodeAssert.partialDeepStrictEqual(decode(order.claims.source.ticket).claims, {
			kind: 'fetch',
			aud: ['core2'],
		})
		await report('core', [{ root: pushed[5], bytes: 1 }])
		const { download } = (await share(id)).latest
		NodeAssert.deepEqual(
			download.holders.map((core) => core.id),
			['core2', 'core'],
		)
		NodeAssert.deepEqual(decode(download.ticket).claims.aud, ['core2', 'core'])

		await call('DeleteSharedInstance', { id })

		// A 3 GB allowance on other people's Cores, across every share's kept versions. Each exactly
		// 1 GiB once encrypted: 1,024 chunks of 16 tag bytes each.
		const large = () => [file('large.jar', 'mod', GB - 16 * 1024)]
		const shares = []
		for (const name of ['A', 'B', 'C']) {
			const files = large()
			shares.push({ ...(await newShare(files, { name })), root: root(files), files })
		}
		// Versions still uploading count too, so pushes to several shares at once cannot pass.
		const small = [file('one.jar', 'mod', 1)]
		await NodeAssert.rejects(newShare(small), {
			_tag: 'LimitReached',
			message: /Delete old versions to free space/,
		})
		const holding = (roots) =>
			report(
				'core2',
				roots.map((root) => ({ root, bytes: GB })),
			)
		await holding(shares.map((entry) => entry.root))
		await refused(newShare(small), 'LimitReached')
		// Replacing a share's own version is fine.
		await push(shares[0].id, shares[0].files)
		// The Core drops a deleted share's files at its next full report.
		await call('DeleteSharedInstance', { id: shares[2].id })
		NodeAssert.deepEqual((await holding(shares.map((entry) => entry.root))).drop, [shares[2].root])

		// A new file in B's next version adds to usage; the same file again in A's did not. Over the
		// allowance, deleting an old version frees the space.
		const usage = () => call('GetShareStorage', undefined)
		NodeAssert.equal((await usage()).used, 2 * GB)
		// Files said to be smaller than they are make another version, which no store ever holds.
		const understated = await newShare([{ ...shares[0].files[0], objectSize: 1 }])
		await holding([shares[0].root, shares[1].root])
		NodeAssert.equal((await share(understated.id)).latest.ready, false)
		await call('DeleteSharedInstance', { id: understated.id })
		const bigger = large()
		await push(shares[1].id, bigger)
		await holding([shares[0].root, shares[1].root, root(bigger)])
		const overview = await usage()
		NodeAssert.deepEqual([overview.used, overview.allowance], [3 * GB, 3 * GB])
		const b = overview.shares.find((entry) => entry.id === shares[1].id)
		NodeAssert.equal(b.counted, true)
		NodeAssert.deepEqual(
			b.versions.map(({ version, ready, current }) => ({ version, ready, current })),
			[
				{ version: 2, ready: true, current: true },
				{ version: 1, ready: true, current: false },
			],
		)
		await refused(call('DeleteVersion', { id: b.id, version: 2 }), 'Conflict')
		await refused(call('DeleteVersion', { id: b.id, version: 1 }, 'mra_friend'), 'Forbidden')
		await call('DeleteVersion', { id: b.id, version: 1 })
		NodeAssert.equal((await usage()).used, 2 * GB)
		NodeAssert.deepEqual(await stored(b.id), [2])

		// An instance with a server on the owner's Core is homed there, its replica on a Core friends
		// can reach once it has members.
		const served = await newShare([])
		await call('InviteInstanceUsers', { id: served.id, userIds: ['friend'] })
		const world = [file('world.jar', 'mod', 1000)]
		const pushedWorld = await push(served.id, world, { serverCore: 'core' })
		NodeAssert.equal(pushedWorld.upload.core.id, 'core')
		NodeAssert.deepEqual(await placed(served.id), { home: 'core', replica: 'core2' })
		// A Core hears on its link what to store: first what changed while it had none, which is the
		// version deleted above.
		const link = await sharing.link('core2')
		NodeAssert.deepEqual(await link.next(), { _tag: 'Store', drop: [shares[1].root], pull: [] })
		// The replica is told to copy a version the moment the home confirms it.
		await report('core', [{ root: root(world), bytes: bytesOf(world) }], { gone: [] })
		const copy = await link.next()
		NodeAssert.deepEqual([copy.drop, copy.pull.map((entry) => entry.root)], [[], [root(world)]])
		// And to drop a deleted share's files as it goes.
		await call('DeleteSharedInstance', { id: shares[0].id })
		NodeAssert.deepEqual((await link.next()).drop, [shares[0].root])
		link.close()
		// A Core whose owner turns storage off runs privately: other people's shares move off it.
		await report('core2', [], { enabled: false })
		NodeAssert.deepEqual(await placed(served.id), { home: 'core', replica: null })
		// With no one else's Core offering storage, the owner's own takes a share without a server.
		const fallback = await newShare([file('fallback.jar', 'mod', 1000)])
		NodeAssert.equal(fallback.upload.core.id, 'core')
		// An owner whose Core runs privately keeps every share there alone, using no allowance.
		await report('core', [], { enabled: false })
		const alone = await newShare([file('alone.jar', 'mod', 1000)])
		NodeAssert.equal(alone.upload.core.id, 'core')
		const own = (await usage()).shares.find((entry) => entry.id === alone.id)
		NodeAssert.deepEqual([own.counted, own.used], [false, 0])
	} finally {
		await sharing.dispose()
	}
})
