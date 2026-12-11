import { desktop, instancePaths, updates } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { save } from '../platform/dialog.ts'
import { runOp } from '../platform/ops.ts'
import { getBoot } from '../platform/os.ts'

export const isDev = () => getBoot().dev

export const areUpdatesEnabled = () => getBoot().updates_enabled

export const checkForUpdate = Local.use((local) => local.call(updates.checkForUpdate))

// The App keeps the update its last check found, so the old rid argument is gone.
export const getUpdateSize = Local.use((local) => local.call(updates.getUpdateSize))

export const enqueueUpdateForInstallation = Effect.gen(function* () {
	const op = crypto.randomUUID()
	const { error } = yield* runOp(
		op,
		Local.use((local) => local.call(updates.downloadUpdate, { body: { op } })),
	)
	if (error) return yield* Effect.fail(ApiCallError.of(0, error.error, error.description))
})

export const setRestartAfterPendingUpdate = (shouldRestart: boolean) =>
	Local.use((local) =>
		local.call(updates.setRestartAfterUpdate, { body: { restart: shouldRestart } }),
	)

export const restartApp = Local.use((local) => local.call(updates.restartApp))

const OS_NAMES = { windows: 'Windows', macos: 'MacOS', linux: 'Linux' } as const

/** One of 'Windows', 'Linux', 'MacOS'. */
export const getOS = () => OS_NAMES[getBoot().platform]

export const isNetworkMetered = Local.use((local) => local.call(desktop.checkNetworkMetered))

export const openPath = (path: string) =>
	Local.use((local) => local.call(desktop.openPath, { body: { path } }))

export const highlightInFolder = (path: string) =>
	Local.use((local) => local.call(desktop.revealPath, { body: { path } }))

export const createInstanceShortcut = (
	instanceName: string,
	instanceId: string,
	options: { server?: string; singleplayerWorld?: string } = {},
) =>
	Effect.gen(function* () {
		const outputPath = yield* save({ defaultPath: `Modrinth - ${instanceName}` })
		if (!outputPath) return null
		return yield* Local.use((local) =>
			local.call(desktop.createShortcut, {
				body: {
					instance_name: instanceName,
					instance_id: instanceId,
					output_path: outputPath,
					server: options.server ?? null,
					singleplayer_world: options.singleplayerWorld ?? null,
				},
			}),
		)
	})

export const showAppDbBackupsFolder = Local.use((local) =>
	local.call(desktop.openFolder, { body: { folder: 'app_db_backups' } }),
)

/** Opens an instance's folder in the OS file explorer. */
export const showInstanceInFolder = (instanceId: string) =>
	// PORT: helpers/instance.ts `get_full_path` (A2), which this calls once it lands.
	Local.use((local) =>
		local.call(instancePaths.getInstancePath, { params: { id: instanceId } }),
	).pipe(Effect.flatMap(openPath))

export const highlightModInInstance = (instanceId: string, projectPath: string) =>
	// PORT: helpers/instance.ts `get_mod_full_path` (A2), which this calls once it lands.
	Local.use((local) =>
		local.call(instancePaths.getInstanceContentPath, {
			params: { id: instanceId },
			query: { project_path: projectPath },
		}),
	).pipe(Effect.flatMap(highlightInFolder))

export const copyToClipboard = (text: string) =>
	Effect.promise(() => navigator.clipboard.writeText(text))
