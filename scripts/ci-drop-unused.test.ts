import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

// The test runs the script as its own process, which hides it from `vitest --changed`.
import './ci-drop-unused.ts?raw'

const SCRIPT = NodePath.join(import.meta.dirname, 'ci-drop-unused.ts')
const USED = '1111111111111111'
const OLD = '2222222222222222'

describe('ci-drop-unused', () => {
	it('keeps what Cargo read since the mark and drops the rest', () => {
		const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'ci-drop-unused-'))
		const run = (action: string) =>
			NodeChildProcess.execFileSync(process.execPath, [SCRIPT, action, folder])
		const path = (...names: string[]) => NodePath.join(folder, ...names)
		const write = (file: string, seconds: number) => {
			NodeFS.mkdirSync(NodePath.dirname(path(file)), { recursive: true })
			NodeFS.writeFileSync(path(file), '')
			NodeFS.utimesSync(path(file), seconds, seconds)
		}
		for (const hash of [USED, OLD]) {
			write(`.fingerprint/my-crate-${hash}/lib-my-crate.json`, 2_000)
			write(`deps/libmy_crate-${hash}.rlib`, 2_000)
			write(`build/my-crate-${hash}/output`, 2_000)
		}
		write('deps/my_program.exe', 2_000)
		for (const [session, seconds] of [
			['my_crate-new/s-last', 4_000],
			['my_crate-new/s-before', 3_000],
			['my_crate-old/s-last', 2_000],
		] as const) {
			write(`incremental/${session}/data`, seconds)
			NodeFS.utimesSync(path('incremental', session), seconds, seconds)
			NodeFS.utimesSync(path('incremental', NodePath.dirname(session)), seconds, seconds)
		}

		run('mark')
		const fingerprint = path('.fingerprint', `my-crate-${USED}`, 'lib-my-crate.json')
		expect(NodeFS.statSync(fingerprint).mtimeMs).toBe(2_000_000)
		// Cargo reading it. Not every disk notes a read by itself.
		NodeFS.utimesSync(fingerprint, 5_000, 2_000)
		run('drop')

		expect(NodeFS.readdirSync(path('.fingerprint'))).toEqual([`my-crate-${USED}`])
		expect(NodeFS.readdirSync(path('build'))).toEqual([`my-crate-${USED}`])
		expect(NodeFS.readdirSync(path('deps')).toSorted()).toEqual([
			`libmy_crate-${USED}.rlib`,
			'my_program.exe',
		])
		expect(NodeFS.readdirSync(path('incremental'))).toEqual(['my_crate-new'])
		expect(NodeFS.readdirSync(path('incremental', 'my_crate-new'))).toEqual(['s-last'])
		NodeFS.rmSync(folder, { recursive: true, force: true })
	})
})
