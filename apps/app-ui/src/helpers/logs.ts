import { logs } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

/** Every buffered live log line of an instance, from the App's ring buffer. */
export const get_live_log_buffer = (instanceId: string) =>
	Local.use((local) => local.call(logs.GetLiveLog, { params: { id: instanceId } }))

/** Clears an instance's live log buffer in the App. */
export const clear_log_buffer = (instanceId: string) =>
	Local.use((local) => local.call(logs.ClearLiveLog, { params: { id: instanceId } }))
