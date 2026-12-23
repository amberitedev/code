// What `vp run modrinth:dev` shows, in Amberite: the same instances, mods, screenshots and server.
// For comparing the two, by hand or with `vp run modrinth:compare`.

import { engine, instance, onCore, server, stack } from '@amberite/fixtures'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { finished } from '../kit/instance.ts'

const GALLERY = 'https://cdn.modrinth.com/data/AANobbMI/images'

const {
	alice,
	cores: [machine],
} = await stack({ apps: ['alice'], cores: [{ owner: 'alice' }] })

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
await Promise.all(
	[
		'd84313e6f57dc9e7896961dbd2dfc2689d482758_350.webp',
		'6b0e58705156ba67a6d97a74b9f9ac05da69f502_350.webp',
		'b681a9e87daa53a0e85336a894db70427007149b_350.webp',
		'56c4599efcb529a19aed0e118caad4178d7fd540.webp',
	].map(async (image, index) => {
		const bytes = new Uint8Array(await (await fetch(`${GALLERY}/${image}`)).arrayBuffer())
		const name = `2026-01-0${index + 1}_12.00.00.png`
		NodeFS.writeFileSync(NodePath.join(survival.dir, 'screenshots', name), bytes)
	}),
)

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
				iconUrl: null,
			},
			link: null,
		}),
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
