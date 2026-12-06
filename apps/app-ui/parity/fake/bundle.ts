// Builds the in-page fake into one script for `addInitScript`, with a world to answer from.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { machineCache, used } from '../builds.ts'
import type { World } from './world.ts'

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
const contracts = NodePath.join(here, '..', '..', '..', '..', 'packages', 'contracts', 'ts')
const NAME = '__parityFake'

/** The fake's code, built only when it or the contracts changed: Vite is large to load. */
export async function bundleFake(): Promise<string> {
	const hash = NodeCrypto.createHash('sha256')
	const sources = [
		...['runtime.ts', 'routes.ts', 'world.ts'].map((name) => NodePath.join(here, name)),
		...NodeFS.readdirSync(contracts).map((name) => NodePath.join(contracts, name)),
	]
	for (const source of sources) hash.update(NodeFS.readFileSync(source))
	const file = machineCache('fake', `${hash.digest('hex').slice(0, 16)}.js`)
	if (NodeFS.existsSync(file)) {
		used(file)
		return NodeFS.readFileSync(file, 'utf8')
	}
	const { build } = await import('vite')
	const output = await build({
		configFile: false,
		logLevel: 'warn',
		build: {
			write: false,
			minify: false,
			lib: { entry: NodePath.join(here, 'runtime.ts'), formats: ['iife'], name: NAME },
		},
	})
	for (const result of Array.isArray(output) ? output : [output]) {
		if (!('output' in result)) continue
		const chunk = result.output.find((item) => item.type === 'chunk')
		if (chunk?.type !== 'chunk') continue
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		NodeFS.writeFileSync(`${file}.${process.pid}`, chunk.code)
		NodeFS.renameSync(`${file}.${process.pid}`, file)
		return chunk.code
	}
	throw new Error('Building the fake produced no script')
}

/** A script that installs the fake with `world` before the page's own code runs. */
export function fakeScript(code: string, world: World): string {
	return `${code}\n;${NAME}.installFake(${JSON.stringify(world)});`
}
