// What `vp run modrinth:dev` shows, in Amberite: the same instances, mods, screenshots and server.
// For comparing the two, by hand or with `vp run modrinth:compare`.

import { engine, friends, instance, onCore, server, stack } from '@amberite/fixtures'
import * as Stream from 'effect/Stream'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { finished } from '../kit/instance.ts'

const {
	alice,
	bob,
	cores: [machine],
} = await stack({ apps: ['alice', 'bob'], cores: [{ owner: 'alice' }] })
await friends(alice, bob)

await instance(alice, { name: 'Plain vanilla', gameVersion: '1.21.1' })
const survival = await instance(alice, {
	name: 'Cozy survival',
	loader: 'fabric',
	gameVersion: '1.21.1',
	mods: [
		// Sodium, one version behind.
		'89KWO2YP',
		// Lithium, Iris and Mod Menu.
		'N08Z8wog',
		'bAo1Qhte',
		'6lgOkclV',
		// Faithful 32x and Complementary Reimagined.
		'ruZOIEZE',
		'fokAwHpM',
	],
	files: { 'options.txt': 'fov:0.0\nlang:en_us\n' },
})
NodeFS.mkdirSync(NodePath.join(survival.dir, 'saves/New World'), { recursive: true })
NodeFS.mkdirSync(NodePath.join(survival.dir, 'screenshots'), { recursive: true })
const sodium = await fetch('https://api.modrinth.com/v2/project/sodium')
const { gallery } = (await sodium.json()) as { gallery: ReadonlyArray<{ url: string }> }
await Promise.all(
	gallery.slice(0, 4).map(async ({ url }, index) => {
		const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
		const name = `2026-01-0${index + 1}_12.00.00.png`
		NodeFS.writeFileSync(NodePath.join(survival.dir, 'screenshots', name), bytes)
	}),
)

const pack = (await (
	await fetch('https://api.modrinth.com/v2/project/fabulously-optimized')
).json()) as { icon_url: string }
await finished(
	alice,
	await engine(alice, (rpc) =>
		rpc.CreateModpackInstanceDiscard({
			instanceId: `local:${NodeCrypto.randomUUID()}`,
			location: {
				_tag: 'FromVersionId',
				projectId: '1KVo5zza',
				versionId: 'N276l2ON',
				title: 'Fabulously Optimized',
				iconUrl: pack.icon_url,
			},
			link: null,
		}),
	),
)

// One share of each kind for Alice's Cloud tab: Bob's, and one of hers. Bob's own Cloud is empty.
await instance(bob, {
	name: 'Weekend adventure',
	loader: 'fabric',
	gameVersion: '1.21.1',
	sharedWith: [alice],
})
const old = {
	instanceId: (await instance(alice, { name: 'Old laptop', gameVersion: '1.21.1' })).id,
}
await engine(alice, (rpc) => rpc.EnsureSharedInstance(old))
await engine(alice, (rpc) =>
	rpc.WatchInstances().pipe(
		Stream.take(1),
		Stream.flatMap((instances) =>
			Stream.fromIterable(instances.filter(({ sharedInstance }) => sharedInstance != null)),
		),
		Stream.runForEach(({ id }) => rpc.RemoveInstance({ id })),
	),
)

const running = await server(machine, {
	name: 'Running server',
	loader: 'fabric',
	gameVersion: '1.21.1',
})
// Lithium, Fabric API and FerriteCore.
for (const versionId of ['N08Z8wog', 'xAFIszFy', 'sOzRw3CG'])
	await engine(machine, (rpc) =>
		rpc.AddProjectFromVersion({
			instanceId: running.id,
			versionId,
			reason: 'standalone',
			dependentOnVersionId: null,
		}),
	)
await onCore(machine, (rpc) =>
	rpc.CreateBackup({ serverId: running.id, name: 'Before the update' }),
)
