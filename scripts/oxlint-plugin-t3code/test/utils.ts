import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeModule from 'node:module'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { assert, test } from 'vitest'

// oxlint loads the plugin in its own process. This import is for `vitest --changed`, which follows imports.
import '../index.ts'

// oxlint is a transitive dependency of vite-plus; resolve the real package through it rather than
// hardcoding where the package manager put it.
const oxlintPackageJsonPath = NodeModule.createRequire(
	NodeModule.createRequire(import.meta.url).resolve('vite-plus/package.json'),
).resolve('oxlint/package.json')
const oxlintBin = NodePath.join(NodePath.dirname(oxlintPackageJsonPath), 'bin', 'oxlint')
const pluginPath = NodePath.join(import.meta.dirname, '..', 'index.ts')

interface RuleHarnessOptions {
	readonly filename?: string
	readonly ruleOptions?: ReadonlyArray<unknown>
}

/** Lints `source` as a file with only `ruleName` on and returns oxlint's exit code and output. */
function lint(ruleName: string, source: string, options: RuleHarnessOptions) {
	const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 't3code-oxlint-'))
	try {
		const config = NodePath.join(folder, '.oxlintrc.json')
		const file = NodePath.join(folder, options.filename ?? 'fixture.ts')
		NodeFS.writeFileSync(
			config,
			JSON.stringify({
				jsPlugins: [{ name: 't3code', specifier: pluginPath }],
				rules: { [ruleName]: ['error', ...(options.ruleOptions ?? [])] },
			}),
		)
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		NodeFS.writeFileSync(file, source)
		// Run through the current Node binary: oxlint's bin is an extensionless shebang script,
		// which Windows cannot spawn directly.
		const result = NodeChildProcess.spawnSync(
			process.execPath,
			[oxlintBin, '--config', config, file],
			{
				encoding: 'utf8',
			},
		)
		return { exitCode: result.status, output: `${result.stdout}${result.stderr}` }
	} finally {
		NodeFS.rmSync(folder, { recursive: true, force: true })
	}
}

/** `valid` and `invalid` register one test each that lints a fixture with a single rule. */
export const createOxlintRuleHarness = (ruleName: string, options: RuleHarnessOptions = {}) => {
	const [pluginName, shortRuleName] = ruleName.split('/')
	const diagnostic = new RegExp(`${pluginName}[(]${shortRuleName}[)]`)
	return {
		valid(name: string, source: string) {
			test(name, () => {
				const { exitCode, output } = lint(ruleName, source, options)
				assert.strictEqual(exitCode, 0, output)
			})
		},
		invalid(name: string, source: string, assertion?: (output: string) => void) {
			test(name, () => {
				const { exitCode, output } = lint(ruleName, source, options)
				assert.notStrictEqual(exitCode, 0, `Expected ${ruleName} to report a failure`)
				assert.match(output, diagnostic)
				assertion?.(output)
			})
		},
	}
}
