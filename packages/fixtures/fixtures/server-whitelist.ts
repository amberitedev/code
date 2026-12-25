// A server shared with bob, so sharing put them and its owner on the whitelist, beside a player
// added by name and a banned one. Bob has a second Minecraft account in the launcher: linking it
// puts it on too. The two names are Mojang's own and need the internet.

import { friends, minecraftAccounts, onCore, server, stack } from '@amberite/fixtures'
import * as Effect from 'effect/Effect'

const {
	alice,
	bob,
	cores: [machine],
} = await stack({ apps: ['alice', 'bob'], cores: [{ owner: 'alice' }] })

await friends(alice, bob)
await minecraftAccounts(bob, [bob, 'BobAlt'])
await onCore(machine, (rpc) => rpc.AcceptEula())
const { id: serverId } = await server(machine, {
	name: 'Survival',
	loader: 'fabric',
	gameVersion: '1.21.1',
	players: [bob],
})
await onCore(machine, (rpc) =>
	Effect.andThen(
		rpc.AllowPlayer({ serverId, name: 'MHF_Steve', id: null }),
		rpc.BanPlayer({ serverId, name: 'MHF_Creeper', id: null, reason: 'Blew up the spawn' }),
	),
)
