#!/usr/bin/env node

// CI starts from the last saved build and saves it again, and Cargo never deletes what a new
// version of a crate replaced, so the saved build only grows. `node scripts/ci-drop-unused.ts mark
// <folder>` before the Cargo commands and `... drop <folder>` after them removes what none of them
// used, such as `target/debug`. Dropping too much only makes the next build compile it.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

const [action, folder] = process.argv.slice(2)
if (!folder || (action !== 'mark' && action !== 'drop')) {
	throw new Error('usage: node scripts/ci-drop-unused.ts mark|drop <folder>')
}

/** Long before any build, so a read after it always moves the access time, also with `relatime`. */
const MARK_SECONDS = 1_000
const HASHED = /-(?<hash>[0-9a-f]{16})(?:\.|$)/

const list = (path: string) => (NodeFS.existsSync(path) ? NodeFS.readdirSync(path) : [])
const units = NodePath.join(folder, '.fingerprint')

if (action === 'mark') {
	for (const unit of list(units)) {
		for (const file of list(NodePath.join(units, unit))) {
			const path = NodePath.join(units, unit, file)
			NodeFS.utimesSync(path, MARK_SECONDS, NodeFS.statSync(path).mtimeMs / 1000)
		}
	}
} else {
	// Cargo reads the fingerprint of every unit it uses, compiled or not.
	const used = new Set<string>()
	/** How many units of each target are in use: each has one folder of incremental data. */
	const targets = new Map<string, number>()
	const all = list(units)
	for (const unit of all) {
		const files = list(NodePath.join(units, unit))
		const read = files.some(
			(file) => NodeFS.statSync(NodePath.join(units, unit, file)).atimeMs > MARK_SECONDS * 1000,
		)
		const hash = HASHED.exec(unit)?.groups?.hash
		if (!read || !hash) continue
		used.add(hash)
		// `lib-engine`, `test-bin-core-cli`: the kind of target, then its name.
		const target = files
			.find((file) => file.endsWith('.json'))
			?.replace(/^(?:test-|bench-)?(?:lib|bin|example|integration-test|bench|build-script)-/, '')
			.replace(/\.json$/, '')
			.replaceAll('-', '_')
		if (target) targets.set(target, (targets.get(target) ?? 0) + 1)
	}
	// Without access times nothing looks used.
	if (used.size === 0) throw new Error(`Cargo read none of the ${all.length} units in ${units}`)

	const drop = (path: string) => NodeFS.rmSync(path, { recursive: true, force: true })
	for (const inside of ['.fingerprint', 'build', 'deps', 'examples']) {
		for (const name of list(NodePath.join(folder, inside))) {
			const hash = HASHED.exec(name)?.groups?.hash
			if (hash && !used.has(hash)) drop(NodePath.join(folder, inside, name))
		}
	}
	// rustc names these after another ID, so each target keeps its newest ones, and of each its last
	// session: rustc leaves the one it started from beside the new one until the next build.
	const newest = (path: string) =>
		list(path)
			.map((name) => ({ path: NodePath.join(path, name), name }))
			.filter((entry) => NodeFS.statSync(entry.path).isDirectory())
			.map((entry) => ({ ...entry, at: NodeFS.statSync(entry.path).mtimeMs }))
			.sort((a, b) => b.at - a.at)
	const kept = new Map<string, number>()
	for (const { name, path } of newest(NodePath.join(folder, 'incremental'))) {
		const target = name.replace(/-[^-]*$/, '')
		const count = (kept.get(target) ?? 0) + 1
		kept.set(target, count)
		if (count > (targets.get(target) ?? 0)) drop(path)
		else for (const session of newest(path).slice(1)) drop(session.path)
	}
	console.log(`Kept ${used.size} of ${all.length} units`)
}
