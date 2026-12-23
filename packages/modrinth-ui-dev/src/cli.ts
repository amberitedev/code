import * as NodePath from 'node:path'
import * as NodeUtil from 'node:util'

import { prepareCheckout, sharedFolder } from './checkout.ts'
import { startServer } from './server.ts'

const USAGE = `Runs Modrinth App's UI in the browser, without its Rust side.

  vp run modrinth:dev [ref] [--port 1420]

  ref   A branch, tag or full commit of Modrinth's, such as main or v0.24.0. main by default.`

const { values, positionals } = NodeUtil.parseArgs({
	allowPositionals: true,
	options: {
		port: { type: 'string', default: '1420' },
		help: { type: 'boolean', short: 'h' },
	},
})
if (values.help) {
	console.log(USAGE)
	process.exit()
}

const worktree = NodePath.resolve(import.meta.dirname, '../../..')
const shared = sharedFolder(worktree)
const ref = positionals[0] ?? 'main'
const port = Number(values.port)
const checkout = await prepareCheckout(ref, NodePath.join(shared, 'checkouts'))
await startServer({
	checkout,
	port,
	dataFolder: NodePath.join(worktree, '.data/modrinth-ui', String(port)),
	cacheFolder: NodePath.join(shared, 'api'),
})
console.log(`Modrinth ${ref} (${checkout.commit.slice(0, 12)}) runs at http://localhost:${port}`)
