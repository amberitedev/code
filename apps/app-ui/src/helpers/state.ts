import { desktop } from '@amberite/contracts/app'
import { loadingBars } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Option, Stream } from 'effect'

interface LoadingBarType {
	type?: string
	version?: string | number
	instance_id?: string
	instance_name?: string
	pack_name?: string
	icon?: string | null
}

export interface LoadingBar {
	id?: string | number
	loading_bar_uuid?: string | number
	title?: string
	message?: string
	current?: number
	total?: number
	bar_type?: LoadingBarType
}

/**
 * Succeeds once the engine is up, and fails with how its start failed. The App's event socket
 * says so once it opens; this opens it when nothing else has.
 */
export const initialize_state = Local.use((local) =>
	Stream.runHead(local.events.on('engine_started')),
).pipe(
	Effect.flatMap((started) => {
		const error = Option.isSome(started) ? started.value.error : null
		return error ? Effect.fail(ApiCallError.of(503, error.error, error.description)) : Effect.void
	}),
)

/** The active progress bars. */
export const progress_bars_list = Local.use((local) => local.call(loadingBars.ListLoadingBars))

/**
 * The command the App was opened with, such as a click on an `.mrpack`. Read it once, when the
 * App is ready to act on it.
 */
export const get_opening_command = Local.use((local) => local.call(desktop.getOpeningCommand))
