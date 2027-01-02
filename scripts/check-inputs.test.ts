import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import {
	hashInputs,
	knipReads,
	lintReads,
	packageFolders,
	type Reads,
	testReads,
	typecheckReads,
	unitTestReads,
} from './check-inputs.ts'

const BUILD_INFO = 'apps/app/node_modules/.cache/typecheck.tsbuildinfo'
const FILES: Readonly<Record<string, unknown>> = {
	'package.json': { name: 'root' },
	'apps/app/package.json': { name: '@a/app', dependencies: { '@a/runtime': 'workspace:*' } },
	'packages/runtime/package.json': {
		name: '@a/runtime',
		devDependencies: { '@a/contracts': 'workspace:*', effect: '4.2.2' },
	},
	'packages/contracts/package.json': { name: '@a/contracts' },
	'packages/other/package.json': { name: '@a/other' },
}

let root = ''
beforeEach(() => {
	root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'check-inputs-'))
	for (const [file, content] of Object.entries(FILES)) write(file, content)
})
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }))

const write = (file: string, content: unknown) => {
	NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true })
	NodeFS.writeFileSync(NodePath.join(root, file), JSON.stringify(content))
}

/** Each file it reads, `~` before one it reads only the name of. */
const read = (reads: Reads, files: ReadonlyArray<string>) =>
	files.flatMap((file) => {
		const what = reads(file)
		return what ? [what === 'name' ? `~${file}` : file] : []
	})

describe('what a step reads', () => {
	it('a typecheck: its package, those it depends on however far, and what it read outside them', () => {
		const folders = packageFolders(root, Object.keys(FILES), 'apps/app')
		expect(folders).toEqual(['apps/app', 'packages/runtime', 'packages/contracts'])
		const files = [
			'apps/app/src/new.ts',
			'packages/contracts/src/a.ts',
			'pnpm-lock.yaml',
			'apps/app/src/a.css',
			'scripts/Helper.ts',
			'apps/backend/package.json',
			'scripts/other.ts',
			'packages/other/src/a.ts',
			'apps/app/README.md',
			'packages/contracts/src/lib.rs',
		]
		const own = files.slice(0, 3).concat('~apps/app/src/a.css')
		// Never checked here, so nothing says what it reads outside.
		expect(read(typecheckReads(root, folders, BUILD_INFO), files)).toEqual([
			...own,
			...files.slice(4, 8),
		])
		write(BUILD_INFO, { fileNames: ['../../src/main.ts', '../../../../scripts/helper.ts'] })
		expect(read(typecheckReads(root, folders, BUILD_INFO), files)).toEqual([
			...own,
			...files.slice(4, 6),
		])
	})

	it('leaves Rust and docs out of the other steps, and keeps what they need', () => {
		const files = ['a/b.rs', 'docs/a.md', 'packages/ui/a.svg', 'apps/app/a.ts', '.gitignore']
		expect(read(knipReads, files)).toEqual(['~a/b.rs', '~docs/a.md', ...files.slice(2)])
		expect(read(lintReads, files)).toEqual(['~packages/ui/a.svg', 'apps/app/a.ts', '.gitignore'])
		expect(read(unitTestReads, [...files, 'a/Cargo.toml'])).toContain('a/Cargo.toml')
		expect(
			read(testReads(['apps/backend'], ['apps/core/ticket.json']), [
				'apps/backend/migrations/1.sql',
				'apps/core/ticket.json',
				'apps/core/src/main.rs',
			]),
		).toEqual(['apps/backend/migrations/1.sql', 'apps/core/ticket.json'])
	})
})

it('hashes only what is read, and sees an edit, a new file, a deletion and a rename', () => {
	const hash = (files: Readonly<Record<string, string>>) =>
		hashInputs(new Map(Object.entries(files)), lintReads)
	const before = hash({ 'a.ts': '1', 'b.ts': '2', 'a.md': '3', 'a.svg': '4' })
	expect(hash({ 'b.ts': '2', 'a.md': 'edited', 'a.ts': '1', 'a.svg': 'edited' })).toBe(before)
	const changes = [
		{ 'a.ts': '1', 'b.ts': 'edited', 'a.svg': '4' },
		{ 'a.ts': '1', 'b.ts': '2', 'c.ts': '3', 'a.svg': '4' },
		{ 'a.ts': '1', 'a.svg': '4' },
		{ 'a.ts': '1', 'c.ts': '2', 'a.svg': '4' },
		{ 'a.ts': '1', 'b.ts': '2', 'b.svg': '4' },
	]
	expect(changes.map(hash)).not.toContain(before)
})
