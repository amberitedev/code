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

interface Diagnostic {
	readonly code?: string
	readonly filename: string
	readonly help?: string
	readonly message: string
	readonly severity: string
}

/**
 * Lints every source as a file of its own with only `ruleName` on, in one oxlint process, because
 * starting oxlint and loading the plugin is nearly all of a run. Returns each one's errors as text.
 */
function lint(ruleName: string, sources: ReadonlyArray<string>, options: RuleHarnessOptions) {
	const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 't3code-oxlint-'))
	try {
		const config = NodePath.join(folder, '.oxlintrc.json')
		NodeFS.writeFileSync(
			config,
			JSON.stringify({
				jsPlugins: [{ name: 't3code', specifier: pluginPath }],
				rules: { [ruleName]: ['error', ...(options.ruleOptions ?? [])] },
			}),
		)
		for (const [index, source] of sources.entries()) {
			const file = NodePath.join(folder, `case-${index}`, options.filename ?? 'fixture.ts')
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, source)
		}
		// Run through the current Node binary: oxlint's bin is an extensionless shebang script,
		// which Windows cannot spawn directly.
		const result = NodeChildProcess.spawnSync(
			process.execPath,
			[oxlintBin, '--config', config, '--format', 'json', folder],
			{ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
		)
		const output = `${result.stdout}${result.stderr}`
		assert.match(result.stdout, /^\s*\{/, output)
		const report = JSON.parse(result.stdout) as {
			readonly diagnostics: ReadonlyArray<Diagnostic>
			readonly number_of_files: number
		}
		// A file oxlint skipped would pass as valid.
		assert.strictEqual(report.number_of_files, sources.length, output)
		return sources.map((_, index) =>
			report.diagnostics
				.filter(
					({ filename, severity }) =>
						severity === 'error' && filename.replaceAll('\\', '/').includes(`/case-${index}/`),
				)
				.map(({ code, help, message }) => [code, message, help].filter(Boolean).join('\n'))
				.join('\n'),
		)
	} finally {
		NodeFS.rmSync(folder, { recursive: true, force: true })
	}
}

/** `valid` and `invalid` register one test each that lints a fixture with a single rule. */
export const createOxlintRuleHarness = (ruleName: string, options: RuleHarnessOptions = {}) => {
	const [pluginName, shortRuleName] = ruleName.split('/')
	const diagnostic = new RegExp(`${pluginName}[(]${shortRuleName}[)]`)
	const sources: string[] = []
	let linted: ReadonlyArray<string> | undefined
	/** Every case is registered before the first one runs, which lints them all. */
	const errorsOf = (source: string) => {
		const index = sources.push(source) - 1
		return () => (linted ??= lint(ruleName, sources, options))[index]!
	}
	return {
		valid(name: string, source: string) {
			const errors = errorsOf(source)
			test(name, () => assert.strictEqual(errors(), ''))
		},
		invalid(name: string, source: string, assertion?: (output: string) => void) {
			const errors = errorsOf(source)
			test(name, () => {
				const output = errors()
				assert.match(output, diagnostic, `Expected ${ruleName} to report a failure`)
				assertion?.(output)
			})
		},
	}
}
