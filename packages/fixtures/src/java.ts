// An App with a new database knows of no Java, and downloads and unpacks one again on its first
// install, even with that Java among its kept game files. So an apply has each App use the Java
// installs its `meta` folder holds, set through the App's own Java settings.
//
// A Core has no such setting, so a server's first install still downloads Java.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import type { JavaVersion } from '@amberite/contracts/engine'

import type { App } from './context.ts'
import { engine } from './engine.ts'

const folder = (app: App) => NodePath.join(app.dir, 'meta', 'java_versions')
/**
 * In a Java's own folder: what an App said the install is, its path from that folder. It is one of
 * the game files, so every checkout's Apps get it with the Java.
 */
const NOTE = 'amberite-install.json'

/** The folder in `java_versions` an install is in, or `undefined` for one from elsewhere. */
function keptIn(app: App, install: JavaVersion): string | undefined {
	const inside = NodePath.relative(folder(app), install.path)
	const [name, ...rest] = inside.split(NodePath.sep)
	// Absolute for a Java on another drive.
	if (NodePath.isAbsolute(inside) || !name || name === '..' || rest.length === 0) return undefined
	return NodeFS.existsSync(install.path) ? NodePath.join(folder(app), name) : undefined
}

/** Points a newly started App at the Java installs it kept. */
export async function useKeptJava(app: App): Promise<void> {
	if (!NodeFS.existsSync(folder(app))) return
	const noted = NodeFS.readdirSync(folder(app)).flatMap((name): ReadonlyArray<JavaVersion> => {
		const file = NodePath.join(folder(app), name, NOTE)
		if (!NodeFS.existsSync(file)) return []
		const install: JavaVersion = JSON.parse(NodeFS.readFileSync(file, 'utf8'))
		return [{ ...install, path: NodePath.join(folder(app), name, install.path) }]
	})
	// Without a note the App searches the whole computer for Java, which takes seconds.
	const known = noted.length > 0 ? noted : await engine(app, (rpc) => rpc.FindJavaInstalls({}))
	note(app, known)
	const majors = new Set<number>()
	// The newest of each major version first.
	for (const install of [...known].sort((left, right) =>
		right.path.localeCompare(left.path, 'en', { numeric: true }),
	)) {
		if (!keptIn(app, install) || majors.has(install.parsedVersion)) continue
		majors.add(install.parsedVersion)
		await engine(app, (rpc) => rpc.SetJavaVersion({ java: install }))
	}
}

/** Notes which Java installs the App ended up with, for the next apply. */
export async function rememberJava(app: App): Promise<void> {
	note(app, await engine(app, (rpc) => rpc.GetJavaVersions()))
}

function note(app: App, installs: ReadonlyArray<JavaVersion>): void {
	for (const install of installs) {
		const kept = keptIn(app, install)
		// One already there is shared with other checkouts, and says the same.
		if (!kept || NodeFS.existsSync(NodePath.join(kept, NOTE))) continue
		const path = NodePath.relative(kept, install.path)
		NodeFS.writeFileSync(NodePath.join(kept, NOTE), JSON.stringify({ ...install, path }))
	}
}
