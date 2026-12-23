// Every kind of card in the library, and an account near its share storage limit. Bob sees an
// instance, a server on his Core and a share of Alice's to install. Alice sees a share she owns but
// removed here, which fills her storage: pushing the notes in "Survival" is refused.

import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { engine, friends, instance, onCore, patch, server, stack } from '@amberite/fixtures'
import * as Stream from 'effect/Stream'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

const {
	alice,
	bob,
	cores: [machine],
} = await stack({ apps: ['alice', 'bob'], cores: [{ owner: 'bob' }] })

await friends(alice, bob)
await onCore(machine, (rpc) => rpc.AcceptEula())
await server(machine, { name: 'Lobby', loader: 'fabric', gameVersion: '1.21.1' })
await instance(bob, { name: 'Vanilla', gameVersion: '1.21.1' })

const worlds = await instance(alice, {
	name: 'Worlds',
	gameVersion: '1.21.1',
	files: { 'config/worlds.txt': 'overworld' },
	sharedWith: [bob],
})
for (const app of [alice, bob])
	await engine(app, (rpc) =>
		rpc.WatchInstances().pipe(
			Stream.take(1),
			Stream.flatMap((instances) =>
				Stream.fromIterable(instances.filter((each) => each.sharedInstance?.id === worlds.share)),
			),
			Stream.runForEach(({ id }) => rpc.RemoveInstance({ id })),
		),
	)
await patch(
	'backend',
	'shared_instance_versions',
	{ instance_id: worlds.share, version: 2 },
	{ bytes: ALLOWANCE_BYTES - 10_000, added: ALLOWANCE_BYTES - 10_000 },
)

await patch(
	'backend',
	'shared_instances',
	{ id: worlds.share },
	{ icon_config: '{"background":{"type":"color","value":"#1bd96a"},"symbol":"grass_block"}' },
)

const survival = await instance(alice, {
	name: 'Survival',
	loader: 'fabric',
	gameVersion: '1.21.1',
	sharedWith: [bob],
})
NodeFS.mkdirSync(NodePath.join(survival.dir, 'config'), { recursive: true })
NodeFS.writeFileSync(NodePath.join(survival.dir, 'config/notes.txt'), 'n'.repeat(50_000))
