// Lets a fixture anywhere on disk, and the kit itself, import the kit and the generated contracts
// by package name under plain Node. Imports nothing from either, so it can load before them.

import * as NodeFS from 'node:fs'
import * as NodeModule from 'node:module'
import * as NodePath from 'node:path'

const CONTRACTS = new URL('../../contracts/', import.meta.url)
const contracts: { exports: Record<string, string> } = JSON.parse(
	NodeFS.readFileSync(new URL('package.json', CONTRACTS), 'utf8'),
)

/** Package names to files, as tsconfig `paths` take them: a `*` stands for the rest of the name. */
export const PACKAGES: Record<string, string> = {
	'@amberite/fixtures': new URL('./index.ts', import.meta.url).href,
	// The contracts' own `exports`, so a fixture imports exactly what the workspace does.
	...Object.fromEntries(
		Object.entries(contracts.exports).map(([path, file]) => [
			`@amberite/contracts${path.slice(1)}`,
			new URL(file, CONTRACTS).href,
		]),
	),
}

/** The file `specifier` names in `PACKAGES`, if it names one. */
function packageFile(specifier: string): string | undefined {
	for (const [name, url] of Object.entries(PACKAGES)) {
		if (name === specifier) return url
		const prefix = name.endsWith('/*') ? name.slice(0, -1) : undefined
		if (prefix && specifier.startsWith(prefix)) {
			return url.replace('*', specifier.slice(prefix.length))
		}
	}
}

let registered = false

export function resolvePackages(): void {
	if (registered) return
	registered = true
	NodeModule.registerHooks({
		resolve(specifier, context, next) {
			const known = packageFile(specifier)
			if (known) return { url: known, shortCircuit: true }
			// The generated contracts import each other without a file extension.
			if (
				specifier.startsWith('.') &&
				context.parentURL?.startsWith('file:') &&
				!NodePath.extname(specifier)
			) {
				const file = new URL(`${specifier}.ts`, context.parentURL)
				if (NodeFS.existsSync(file)) return { url: file.href, shortCircuit: true }
			}
			// rsfx's TypeScript is a submodule with no build; this condition picks its source, as Vite does.
			return next(specifier, { ...context, conditions: [...context.conditions, 'rsfx-source'] })
		},
		load(url, context, next) {
			// A fixture outside the repo has no package.json to say it is an ES module.
			return next(url, url.endsWith('.ts') ? { ...context, format: 'module-typescript' } : context)
		},
	})
}
