// A Core with one Fabric server that is not running.

import { onCore, server, stack } from '@amberite/fixtures'

const {
	cores: [machine],
} = await stack({ apps: ['alice'], cores: [{ owner: 'alice' }] })

await onCore(machine, (rpc) => rpc.AcceptEula())
await server(machine, { name: 'Survival', loader: 'fabric', gameVersion: '1.21.1' })
