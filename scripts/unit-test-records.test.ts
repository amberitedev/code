import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vite-plus/test'

import { readJson, unitTestRecords, writeJson } from './unit-test-records.ts'

const RECORDS = {
	version: 2,
	projects: {
		unit: {
			modules: ['a.test.ts', 'a.ts', 'b.test.ts', 'b.ts'],
			config: { at: 1, deps: [] },
			files: { 'a.test.ts': { at: 1, deps: [0, 1] }, 'b.test.ts': { at: 1, deps: [2, 3] } },
		},
	},
}
const PASSED = new Map(
	Object.entries({ 'a.test.ts': '1', 'a.ts': '1', 'b.test.ts': '1', 'b.ts': '1' }),
)
const EDITED = new Map([...PASSED, ['a.ts', '2']])

let folder = ''
beforeEach(() => {
	folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'unit-test-records-'))
})
afterEach(() => NodeFS.rmSync(folder, { recursive: true, force: true }))

const checkout = (name: string) => {
	const root = NodePath.join(folder, name)
	const file = NodePath.join(
		root,
		'node_modules/.vite/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709/dependencies.json',
	)
	return {
		...unitTestRecords(root, NodePath.join(folder, 'shared.json')),
		/** As Vitest does when its tests end. */
		ran: () => writeJson(file, RECORDS),
		recorded: () => Object.entries(readJson<typeof RECORDS>(file)?.projects.unit.files ?? {}),
	}
}

it('keeps a record while every file the test loaded has the content it ran with', () => {
	const here = checkout('here')
	here.prepare('setup', PASSED)
	here.ran()
	here.finish('setup', PASSED, false)
	here.prepare('setup', PASSED)
	expect(here.recorded()).toEqual(Object.entries(RECORDS.projects.unit.files))
	here.prepare('setup', EDITED)
	expect(here.recorded().map(([file]) => file)).toEqual(['b.test.ts'])
	here.prepare('another lockfile', PASSED)
	expect(here.recorded()).toEqual([])
})

it('gives a new checkout the records that hold there, dated now, and only from a pass', () => {
	const first = checkout('first')
	first.ran()
	first.finish('setup', PASSED, false)
	const second = checkout('second')
	second.prepare('setup', EDITED)
	expect(second.recorded()).toEqual([])
	first.finish('setup', PASSED, true)
	second.prepare('another lockfile', EDITED)
	expect(second.recorded()).toEqual([])
	second.prepare('setup', EDITED)
	expect(second.recorded()).toEqual([['b.test.ts', { at: expect.any(Number), deps: [2, 3] }]])
	expect(second.recorded()[0]![1].at).toBeGreaterThan(1)
})
