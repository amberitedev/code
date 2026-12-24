import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import { crowd } from './crowd.mjs'
import { fakeMojang, minecraftId } from './mojang.mjs'
import { bytesOf, file, root, startSharing } from './sharing.mjs'

// D1 bills the rows a query reads, so a query without its index costs more with every account. Each
// call here reads as many rows among 2,000 other people as among 200.

NodeTest.test('no call reads more as other people join', async () => {
	const mojang = fakeMojang()
	const sharing = await startSharing('scale', { LOCAL_DEV: 'false', TEST_MOJANG_KEY: mojang.key })
	const { backend, db, call, share, push, newShare, report, listen } = sharing
	// Only a Core that reported lately takes a share, so the crowd's have.
	const { now } = await db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now").first()
	const grow = (from, to) => db.batch(crowd(from, to, now).map((sql) => db.prepare(sql)))
	const friend = { user: 'mra_friend' }
	try {
		const { id: spare } = await newShare([])
		let round = 0
		/** What the App and a Core do, each with the rows it read. */
		const measure = async () => {
			const name = `new${round++}`
			await backend.account(name)
			const reads = {}
			const rows = async (what, run) => {
				const before = await backend.rowsRead()
				const result = await run()
				reads[what] = (await backend.rowsRead()) - before
				return result
			}
			const socket = await rows('connect', () => listen('owner'))
			await rows('GetAccount', () => call('GetAccount', undefined))
			const files = [file('a.jar', 'mod', 10)]
			const { id } = await rows('first push', () => newShare(files))
			await rows('first report', () => report('core2', []))
			const held = [{ root: root(files), bytes: bytesOf(files) }]
			await db.prepare("UPDATE shared_instances SET home = 'core2' WHERE id = ?").bind(id).run()
			await rows('report', () => report('core2', held, { gone: [] }))
			await rows('full report', () => report('core2', held))
			await rows('GetShare', () => share(id))
			await rows('invite', () => call('InviteInstanceUsers', { id, userIds: ['friend'] }))
			await rows('accept', () => call('AcceptPendingInvite', { id }, friend.user))
			const link = await rows('CreateInvite', () => call('CreateInvite', { id }))
			await rows('GetInvite', () => sharing.preview(link.id))
			await rows('AcceptInvite', () => call('AcceptInvite', { id, inviteId: link.id }, 'mra_other'))
			const next = [...files, file('b.jar', 'mod', 10)]
			await rows('push', () => push(id, next))
			await rows('member GetShare', () => share(id, friend.user))
			await rows('GetShareStorage', () => call('GetShareStorage', undefined))
			await rows('UpdateShare', () => call('UpdateShare', { id, name: 'New name' }))
			await rows('leave', () =>
				call('RemoveInstanceUsers', { id, userIds: ['friend'] }, friend.user),
			)
			await rows('ReachCore', () => call('ReachCore', { id: 'core', dialer: null }))
			const server = { coreId: 'core', serverId: 'srv', instanceId: spare, name: 'S', port: 1 }
			const invite = { ...server, outside: null, userIds: ['friend'] }
			await rows('InvitePlayers', () => call('InvitePlayers', invite))
			await rows('ListPlayers', () => call('ListPlayers', server))
			await rows('ForgetPlayers', () =>
				call('ForgetPlayers', { serverId: 'srv', shareId: null }, 'amc_core'),
			)
			await rows('DeleteSharedInstance', () => call('DeleteSharedInstance', { id }))
			await rows('SearchUsers', () => call('SearchUsers', { query: 'crowd1' }))
			await rows('GetUsers', () => call('GetUsers', { ids: ['friend', 'crowd5'] }))
			await rows('AddFriend', () => call('AddFriend', { id: 'stranger' }))
			await rows('RemoveFriend', () => call('RemoveFriend', { id: 'stranger' }))
			await rows('BlockUser', () => call('BlockUser', { id: 'stranger' }))
			await rows('UnblockUser', () => call('UnblockUser', { id: 'stranger' }))
			await rows('EditUser', () => call('EditUser', { id: 'owner', bio: name }))
			await rows('RequestSignInCode', () =>
				backend.call('RequestSignInCode', {
					coreId: name,
					name: 'Core',
					address: 'https://192.168.1.9:16662',
					certFingerprint: null,
				}),
			)
			const proof = (player) => mojang.prove({ id: minecraftId(player), name: player })
			await rows('first sign-in', () =>
				backend.call('SignInWithMinecraft', { proof: proof(`${name}first`) }),
			)
			await rows('sign-in', () => backend.call('SignInWithMinecraft', { proof: proof(name) }))
			const alt = { id: minecraftId(`${name}alt`) }
			const mine = `mra_${name}`
			await rows('LinkMinecraftAccounts', () =>
				call('LinkMinecraftAccounts', { proofs: [proof(`${name}alt`)] }, mine),
			)
			await rows('SetMainMinecraftAccount', () => call('SetMainMinecraftAccount', alt, mine))
			await rows('UnlinkMinecraftAccount', () =>
				call('UnlinkMinecraftAccount', { id: minecraftId(name) }, mine),
			)
			await rows('ListPlayerAccounts', () => call('ListPlayerAccounts', undefined, 'amc_core'))
			await rows('LogOut', () => call('LogOut', undefined, `mra_${name}`))
			await backend.session(name)
			await rows('DeleteUser', () => call('DeleteUser', { id: name }, `mra_${name}`))
			socket.close()
			return reads
		}
		await grow(0, 200)
		await measure()
		const few = await measure()
		await grow(200, 2000)
		const many = await measure()
		// A scan would read 1,800 rows more. A few move between calls, as a live message's reads can
		// land in the next one.
		const grew = Object.keys(few).filter((what) => many[what] > few[what] + 100)
		NodeAssert.deepEqual(
			grew.map((what) => `${what}: ${few[what]} rows, then ${many[what]}`),
			[],
		)
		if (process.env.SHOW_ROWS) console.table({ few, many })
	} finally {
		await sharing.dispose()
	}
})
