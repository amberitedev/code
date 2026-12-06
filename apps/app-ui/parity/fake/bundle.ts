// Builds the in-page fake into one script for `addInitScript`, with a world to answer from.

import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { build } from 'vite'

import type { World } from './world.ts'

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
const NAME = '__parityFake'

/** The fake's code, built once per run. */
export async function bundleFake(): Promise<string> {
	const output = await build({
		configFile: false,
		logLevel: 'warn',
		build: {
			write: false,
			minify: false,
			lib: { entry: NodePath.join(here, 'runtime.ts'), formats: ['iife'], name: NAME },
		},
	})
	const outputs = Array.isArray(output) ? output : [output]
	for (const result of outputs) {
		if (!('output' in result)) continue
		const chunk = result.output.find((item) => item.type === 'chunk')
		if (chunk?.type === 'chunk') return chunk.code
	}
	throw new Error('Building the fake produced no script')
}

/** A script that installs the fake with `world` before the page's own code runs. */
export function fakeScript(code: string, world: World): string {
	return `${code}\n;${NAME}.installFake(${JSON.stringify(world)});`
}
