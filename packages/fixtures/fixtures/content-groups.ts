// An instance and a server whose mods are in content groups: a full one, an empty one, and in the
// instance some mods in none. Its loose jars are not real mods, so list them and never play it.

import { type App, type Core, engine, instance, server, stack } from '@amberite/fixtures'

// FerriteCore: its project, and the version `mods.ts` pins.
const FERRITE_CORE = { key: 'project:uXXizFIs', version: 'zQSo4nxk' }

const {
	alice,
	cores: [machine],
} = await stack({ apps: ['alice'], cores: [{ owner: 'alice' }] })

const played = await instance(alice, {
	name: 'Grouped',
	loader: 'fabric',
	gameVersion: '1.21.1',
	mods: ['ferrite-core'],
	files: { 'mods/minimap.jar': '1', 'mods/waypoints.jar': '2', 'mods/zoom.jar': '3' },
})
await group(alice, played.id, [FERRITE_CORE.key, 'file:minimap.jar'])

const served = await server(machine, {
	name: 'Grouped server',
	loader: 'fabric',
	gameVersion: '1.21.1',
})
await engine(machine, (rpc) =>
	rpc.AddProjectFromVersion({
		instanceId: served.id,
		versionId: FERRITE_CORE.version,
		reason: 'standalone',
		dependentOnVersionId: null,
	}),
)
await group(machine, served.id, [FERRITE_CORE.key])

/** Puts the mods in a group, below an empty one. */
async function group(who: App | Core, instanceId: string, itemKeys: ReadonlyArray<string>) {
	const mods = { instanceId, projectType: 'mod' } as const
	await engine(who, (rpc) => rpc.CreateContentGroup({ ...mods, name: 'Performance', itemKeys }))
	await engine(who, (rpc) => rpc.CreateContentGroup({ ...mods, name: 'Later', itemKeys: [] }))
}
