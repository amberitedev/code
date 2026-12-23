import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

// The test runs the script as its own process, which hides it from `vitest --changed`.
import './ci-restore-mtimes.ts?raw'

const SCRIPT = NodePath.join(import.meta.dirname, 'ci-restore-mtimes.ts')

describe('ci-restore-mtimes', () => {
	it('gives unchanged files their saved mtime and changed files one newer than any saved build', () => {
		const repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'ci-restore-mtimes-'))
		const git = (...args: string[]) =>
			NodeChildProcess.execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
		git('init', '--quiet')
		NodeFS.writeFileSync(NodePath.join(repo, 'unchanged.rs'), 'fn a() {}')
		NodeFS.writeFileSync(NodePath.join(repo, 'changed.rs'), 'fn b() {}')
		git('add', '.')

		// The last build compiled both files at 2,000s; `changed.rs` has changed since, and its
		// checkout is older than that build.
		const savedMs = 1_000_000
		const builtMs = 2_000_000
		const manifest = NodePath.join(repo, 'target', 'ci-mtimes.json')
		NodeFS.mkdirSync(NodePath.dirname(manifest))
		NodeFS.writeFileSync(
			manifest,
			JSON.stringify({
				'unchanged.rs': { blob: git('hash-object', 'unchanged.rs'), mtimeMs: savedMs },
				'changed.rs': { blob: 'a blob that no longer matches', mtimeMs: savedMs },
			}),
		)
		NodeFS.utimesSync(NodePath.join(repo, 'changed.rs'), 1_500, 1_500)

		NodeChildProcess.execFileSync(process.execPath, [SCRIPT, manifest], { cwd: repo })

		const mtime = (file: string) => NodeFS.statSync(NodePath.join(repo, file)).mtimeMs
		expect(mtime('unchanged.rs')).toBe(savedMs)
		expect(mtime('changed.rs')).toBeGreaterThan(builtMs)
		NodeFS.rmSync(repo, { recursive: true, force: true })
	})
})
