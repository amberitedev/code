#!/usr/bin/env node

// Cargo rebuilds a crate when a source file, or a folder a build script watches, is newer than its
// last build, and a fresh checkout makes every one new. CI keeps its target folder between runs, so
// this gives each tracked file whose content matches the manifest, and each folder whose entries do,
// the mtime it had then, and makes the rest new.
//
//   node scripts/ci-restore-mtimes.ts <manifest>
//
// The manifest is rewritten before anything compiles, so no kept artifact is older than the manifest
// that describes its sources.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

type Manifest = Record<string, { blob: string; mtimeMs: number }>

const manifestPath = process.argv[2]
if (!manifestPath) throw new Error('usage: node scripts/ci-restore-mtimes.ts <manifest>')

const previous: Manifest = NodeFS.existsSync(manifestPath)
	? JSON.parse(NodeFS.readFileSync(manifestPath, 'utf8'))
	: {}

// Each tracked file's blob, and each folder's entries, which stand in for its content.
const blobs = new Map<string, string>()
const folders = new Map<string, Set<string>>()
// `git ls-files -s -z`: "<mode> <blob> <stage>\t<path>\0" per file.
const entries = NodeChildProcess.execFileSync('git', ['ls-files', '-s', '-z'], {
	encoding: 'utf8',
	maxBuffer: 64 * 1024 * 1024,
}).split('\0')
for (const entry of entries) {
	const fields = /^(?<mode>\d+) (?<blob>\w+) \d+\t(?<path>.+)$/s.exec(entry)?.groups
	// Symlinks and submodules have no mtime of their own to keep.
	if (!fields?.blob || !fields.path || fields.mode === '120000' || fields.mode === '160000')
		continue
	blobs.set(fields.path, fields.blob)
	for (let path = fields.path; path.includes('/'); path = NodePath.posix.dirname(path)) {
		const folder = NodePath.posix.dirname(path)
		folders.set(folder, (folders.get(folder) ?? new Set()).add(NodePath.posix.basename(path)))
	}
}
for (const [folder, names] of folders) {
	const listing = [...names].sort().join('\0')
	blobs.set(folder, NodeCrypto.createHash('sha1').update(listing).digest('hex'))
}

const next: Manifest = {}
let restored = 0
for (const [path, blob] of blobs) {
	const kept = previous[path]
	if (kept?.blob === blob) {
		const seconds = kept.mtimeMs / 1000
		NodeFS.utimesSync(path, seconds, seconds)
		next[path] = kept
		restored++
	} else {
		// Now, not the checkout's time: a build saved after the checkout would otherwise look newer.
		const now = Date.now()
		NodeFS.utimesSync(path, now / 1000, now / 1000)
		next[path] = { blob, mtimeMs: now }
	}
}

NodeFS.mkdirSync(NodePath.dirname(manifestPath), { recursive: true })
NodeFS.writeFileSync(manifestPath, JSON.stringify(next))
console.log(`Restored ${restored} of ${Object.keys(next).length} mtimes`)
