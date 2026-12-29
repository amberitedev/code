import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { expect, it } from 'vite-plus/test'

import { localCrates } from './crates.ts'

it("finds the crates the workspace's build with outside it, without those only their tests use", () => {
	const scratch = NodeFS.realpathSync.native(
		NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-crates-')),
	)
	const crate = (folder: string, dependencies = '') => {
		const path = NodePath.join(scratch, folder)
		NodeFS.mkdirSync(NodePath.join(path, 'src'), { recursive: true })
		NodeFS.writeFileSync(NodePath.join(path, 'src', 'lib.rs'), '')
		NodeFS.writeFileSync(
			NodePath.join(path, 'Cargo.toml'),
			`[package]\nname = "${NodePath.basename(folder)}"\nversion = "0.0.0"\nedition = "2024"\n${dependencies}`,
		)
	}
	try {
		NodeFS.writeFileSync(
			NodePath.join(scratch, 'Cargo.toml'),
			'[workspace]\nmembers = ["app"]\nexclude = ["library"]\nresolver = "3"\n',
		)
		crate(
			'app',
			'[dependencies]\ncore = { path = "../library/core" }\n[dev-dependencies]\ntesting = { path = "../library/testing" }\n',
		)
		NodeFS.mkdirSync(NodePath.join(scratch, 'library'))
		NodeFS.writeFileSync(
			NodePath.join(scratch, 'library', 'Cargo.toml'),
			'[workspace]\nmembers = ["*"]\nresolver = "3"\n',
		)
		crate(
			'library/core',
			'[dependencies]\nmacros = { path = "../macros" }\n[dev-dependencies]\nfixtures = { path = "../fixtures" }\n',
		)
		for (const name of ['macros', 'testing', 'fixtures', 'unused']) crate(`library/${name}`)

		const names = (outside: boolean) =>
			[...localCrates(scratch, { outside }).values()].map((found) => found.name).sort()
		expect(names(false)).toEqual(['app'])
		expect(names(true)).toEqual(['app', 'core', 'macros', 'testing'])
	} finally {
		NodeFS.rmSync(scratch, { force: true, recursive: true })
	}
})
