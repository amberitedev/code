import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

const LANGUAGE_COVERAGE =
	'packages/ui/src/layouts/wrapped/settings/language-settings/language-settings-coverage.generated.ts'

export type Checkout = { readonly folder: string; readonly commit: string }

/** Where every worktree keeps what never changes: Modrinth's versions and public API answers. */
export function sharedFolder(worktree: string): string {
	const gitFolder = NodeChildProcess.execFileSync(
		'git',
		['rev-parse', '--path-format=absolute', '--git-common-dir'],
		{ cwd: worktree, encoding: 'utf8', windowsHide: true },
	).trim()
	return NodePath.join(NodePath.dirname(gitFolder), '.data/modrinth-ui')
}

/** Modrinth's source at `ref`, installed and ready for Vite. `store` keeps one per commit. */
export async function prepareCheckout(ref: string, store: string): Promise<Checkout> {
	const commit = resolveCommit(ref)
	const folder = NodePath.join(store, commit.slice(0, 12))
	const ready = NodePath.join(folder, '.ready')
	if (NodeFS.existsSync(ready)) return { folder, commit }

	console.log(`Preparing Modrinth ${ref} (${commit.slice(0, 12)}), once per version.`)
	await downloadSource(commit, folder)
	run(
		'pnpm install --frozen-lockfile --ignore-scripts --filter @modrinth/monorepo --filter @modrinth/app-frontend...',
		folder,
	)
	// Modrinth's UI imports this file, but only their build writes it.
	const manifest = NodeFS.readFileSync(NodePath.join(folder, 'package.json'), 'utf8')
	if (manifest.includes('"i18n:coverage"')) {
		run(`node scripts/run.mjs coverage-i18n --write ${LANGUAGE_COVERAGE} --quiet`, folder)
	}
	NodeFS.writeFileSync(ready, commit)
	return { folder, commit }
}

/** Unpacks the parts of Modrinth's monorepo the app's UI builds from. */
async function downloadSource(commit: string, folder: string): Promise<void> {
	NodeFS.rmSync(folder, { recursive: true, force: true })
	NodeFS.mkdirSync(folder, { recursive: true })
	const response = await fetch(`https://codeload.github.com/modrinth/code/tar.gz/${commit}`)
	if (!response.ok) throw new Error(`GitHub answered ${response.status} for Modrinth ${commit}.`)
	const archive = `${folder}.tar.gz`
	NodeFS.writeFileSync(archive, Buffer.from(await response.arrayBuffer()))
	// `.dockerignore` is a symlink, which Windows refuses to unpack.
	const skipped = ['*/apps/frontend/*', '*/apps/labrinth/*', '*/.dockerignore']
	const { status, stderr } = NodeChildProcess.spawnSync(
		'tar',
		[
			...skipped.map((path) => `--exclude=${path}`),
			'--strip-components=1',
			'-xzf',
			NodePath.basename(archive),
			'-C',
			NodePath.basename(folder),
		],
		{ cwd: NodePath.dirname(folder), encoding: 'utf8', windowsHide: true },
	)
	NodeFS.rmSync(archive)
	if (status !== 0) throw new Error(`Could not unpack Modrinth's source: ${stderr}`)
}

/** The commit a branch, tag or full `refs/…` name of Modrinth's points at now. */
function resolveCommit(ref: string): string {
	if (/^[0-9a-f]{40}$/.test(ref)) return ref
	const name = ref.replace(/^modrinth\//, '')
	const names = name.startsWith('refs/')
		? [name]
		: [`refs/tags/${name}^{}`, `refs/tags/${name}`, `refs/heads/${name}`]
	const listed = NodeChildProcess.execFileSync(
		'git',
		['ls-remote', 'https://github.com/modrinth/code', ...names],
		{ encoding: 'utf8', windowsHide: true },
	)
	const commits = new Map(
		listed.split('\n').map((line) => line.split('\t').toReversed() as [string, string]),
	)
	const commit = names.map((entry) => commits.get(entry)).find(Boolean)
	if (!commit) {
		throw new Error(`Modrinth has no branch or tag "${name}". Commits need all 40 characters.`)
	}
	return commit
}

function run(command: string, cwd: string): void {
	console.log(`$ ${command}`)
	// Vite+ passes module hooks down through NODE_OPTIONS, and they break Modrinth's own scripts.
	const env = { ...process.env, NODE_OPTIONS: '' }
	NodeChildProcess.execSync(command, { cwd, env, stdio: 'inherit', windowsHide: true })
}
