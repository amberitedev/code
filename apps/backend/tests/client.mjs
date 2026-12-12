import * as NodeFSP from 'node:fs/promises'
import * as NodeModule from 'node:module'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

const require = NodeModule.createRequire(import.meta.url)
const { build } = NodeModule.createRequire(require.resolve('wrangler'))('esbuild')

// `rpc.ts` imports the contracts' TypeScript, which Node does not resolve on its own. The bundle
// carries its own `effect`, which callers use through `client`.
// Written to a file rather than imported from a data URL, which every stack trace would quote whole.
const clientFile = NodePath.join(
	await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), 'backend-client-')),
	'rpc.mjs',
)
await build({
	entryPoints: [NodeURL.fileURLToPath(new URL('rpc.ts', import.meta.url))],
	bundle: true,
	outfile: clientFile,
	format: 'esm',
	platform: 'node',
})
/** `Effect`, `Exit`, `Cause`, `withClient`, `caller` and `PUSH_BATCH_FILES` from `rpc.ts`. */
export const client = await import(NodeURL.pathToFileURL(clientFile).href)
