// What a checkout starts with: your local ModrinthApp account and a few real instances cloned
// read-only, plus a friend, a paired Core, a shared instance, and a server. Falls back to `alice`
// on machines without ModrinthApp.

import {
	type App,
	cloneModrinthInstances,
	friends,
	instance,
	linkRealMinecraft,
	modrinthAppAccount,
	server,
	stack,
} from '@amberite/fixtures'

const local = modrinthAppAccount()
const ownerName = local && local.amberiteName !== 'bob' ? local.amberiteName : 'alice'

const made = await stack({
	apps: [ownerName, 'bob'],
	cores: [{ owner: ownerName }],
})
const owner = made[ownerName] as App
const bob = made.bob as App
const [machine] = made.cores

await friends(owner, bob)

await Promise.all([
	instance(owner, {
		name: 'Survival',
		loader: 'fabric',
		gameVersion: '1.21.1',
		mods: ['ferrite-core'],
		sharedWith: [bob],
	}),
	instance(bob, { name: 'Vanilla', gameVersion: '1.21.1' }),
	server(machine!, { name: 'Survival server', loader: 'fabric', gameVersion: '1.21.1' }),
])

// Run SQLite clones and Minecraft linking last so `owner` only restarts once at the end.
if (local) {
	if (ownerName === local.amberiteName) await linkRealMinecraft(owner, local)
	await cloneModrinthInstances(owner, local.dir)
}
