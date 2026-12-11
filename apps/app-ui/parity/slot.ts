// Runs a heavy command (typecheck, tests) once the machine has memory for it, sharing the parity
// build slots so parallel agents queue instead of running the machine out of memory.
// Usage: node apps/app-ui/parity/slot.ts <command> [args...]
import * as NodeChildProcess from 'node:child_process'

import { buildSlot } from './builds.ts'

const [command, ...args] = process.argv.slice(2)
if (command === undefined) {
	console.error('usage: node apps/app-ui/parity/slot.ts <command> [args...]')
	process.exit(2)
}
let status = 1
await buildSlot(() => {
	status = NodeChildProcess.spawnSync(command, args, { stdio: 'inherit', shell: true }).status ?? 1
})
process.exit(status)
