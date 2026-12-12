import { mkdtemp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('wrangler'))('esbuild')

// `rpc.ts` imports the contracts' TypeScript, which Node does not resolve on its own. The bundle
// carries its own `effect`, which callers use through `client`.
// Written to a file rather than imported from a data URL, which every stack trace would quote whole.
const clientFile = path.join(await mkdtemp(path.join(tmpdir(), 'backend-client-')), 'rpc.mjs')
await build({
	entryPoints: [fileURLToPath(new URL('rpc.ts', import.meta.url))],
	bundle: true,
	outfile: clientFile,
	format: 'esm',
	platform: 'node',
})
/** `Effect`, `Exit`, `Cause`, `withClient`, `caller` and `PUSH_BATCH_FILES` from `rpc.ts`. */
export const client = await import(pathToFileURL(clientFile).href)
