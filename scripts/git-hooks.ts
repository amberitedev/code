// Runs in the install's `prepare`, before `vp config`. Git shares core.hooksPath with every
// worktree, so an absolute path sends all of them to one checkout's hooks, and on Windows the
// drive colon splits the PATH vp's dispatcher builds. vp config keeps any existing value, so
// an absolute path to a `.vite-hooks/_` dispatcher is made relative here and each checkout runs its own.

import * as NodeChildProcess from 'node:child_process'
import * as NodePath from 'node:path'

const DISPATCHER = '.vite-hooks/_'

// No git, or no hooksPath set: nothing to fix.
const read = NodeChildProcess.spawnSync('git', ['config', '--get', 'core.hooksPath'], {
	encoding: 'utf8',
})
const configured = read.status === 0 ? read.stdout.trim() : ''
const normalized = configured.replaceAll('\\', '/').replace(/\/$/, '')
if (NodePath.isAbsolute(configured) && normalized.endsWith(`/${DISPATCHER}`)) {
	NodeChildProcess.spawnSync('git', ['config', 'core.hooksPath', DISPATCHER])
}
