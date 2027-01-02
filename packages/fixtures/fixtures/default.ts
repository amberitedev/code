// What a checkout starts with: a library like a real player's, made smaller. Alice follows a public
// modpack, built two big packs by hand, with mods that are behind or off, and has a vanilla instance
// and "Survival", shared with her friend Bob. Her Core has a stopped server.
// Only the vanilla and shared instances can be played as they are: see `lookalike`.

import {
	CREATE_NEOFORGE,
	editorIcon,
	engine,
	friends,
	instance,
	lookalike,
	played,
	server,
	stack,
	TECH_FORGE,
} from '@amberite/fixtures'

const {
	alice,
	bob,
	cores: [machine],
} = await stack({ apps: ['alice', 'bob'], cores: [{ owner: 'alice' }] })

await friends(alice, bob)

await Promise.all([
	shared(),
	rest(),
	instance(bob, { name: 'Vanilla', gameVersion: '1.21.1' }),
	host(),
])

// Has the most to do after its install, so it waits for nothing.
async function shared() {
	const survival = await instance(alice, {
		name: 'Survival',
		loader: 'fabric',
		gameVersion: '1.21.1',
		icon: 'campfire',
		// With Fabric API, Lithium and Mod Menu.
		mods: ['ferrite-core', 'xAFIszFy', 'N08Z8wog', '6lgOkclV'],
		sharedWith: [bob],
	})
	await played(survival, { hoursAgo: 3, hours: 42 })
}

async function rest() {
	// An App's first install checks every game file, and a later one finds that done. So one goes
	// before the others.
	const vanilla = await instance(alice, {
		name: 'Vanilla',
		gameVersion: '1.21.1',
		icon: 'grass_block',
	})
	const [pack, cogs, moonbase] = await Promise.all([
		// Visualsmaxxing for Minecraft 1.21.11.
		lookalike(alice, { modpack: 'CcB2qyMW', loader: 'fabric', loaderVersion: '0.18.4' }),
		lookalike(alice, {
			name: 'Cogs & Crops',
			loader: 'neoforge',
			gameVersion: '1.21.1',
			loaderVersion: '21.1.225',
			icon: 'cogwheel',
			content: CREATE_NEOFORGE,
		}),
		lookalike(alice, {
			name: 'Moonbase',
			loader: 'forge',
			gameVersion: '1.20.1',
			loaderVersion: '47.4.10',
			icon: 'space_helmet',
			content: TECH_FORGE,
		}),
	])
	await played(cogs, { hoursAgo: 28, hours: 26 })
	await played(pack, { hoursAgo: 6 * 24, hours: 19 })
	await played(vanilla, { hoursAgo: 40 * 24, hours: 2 })
	await played(moonbase, { hoursAgo: 130 * 24, hours: 15 })
}

async function host() {
	const { id } = await server(machine, {
		name: 'Survival server',
		loader: 'fabric',
		gameVersion: '1.21.1',
		mods: ['ferrite-core', 'xAFIszFy', 'N08Z8wog'],
	})
	await engine(machine, (rpc) =>
		rpc.SetEditedInstanceIcon({ instanceId: id, ...editorIcon('campfire') }),
	)
}
