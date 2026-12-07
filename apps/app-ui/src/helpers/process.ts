import { processes } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

/** The processes running an instance. */
export const get_by_instance_id = (instanceId: string) =>
	Local.use((local) => local.call(processes.ListInstanceProcesses, { params: { id: instanceId } }))

/** Every running process. */
export const get_all = Local.use((local) => local.call(processes.ListProcesses))

export const kill = (uuid: string) =>
	Local.use((local) => local.call(processes.KillProcess, { params: { uuid } }))
