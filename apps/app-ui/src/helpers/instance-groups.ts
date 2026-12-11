import { instanceGroups, type InstanceGroupMembershipUpdate } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'

export type {
	InstanceGroupDefinition,
	InstanceGroupMembershipUpdate,
} from '@amberite/contracts/app'

export const FAVORITES_GROUP_ID = 'group:favorites'
export const MAX_INSTANCE_GROUP_NAME_LENGTH = 256

export const list_groups = () => Local.use((local) => local.call(instanceGroups.listInstanceGroups))

export const create_group = (name: string) =>
	Local.use((local) => local.call(instanceGroups.createInstanceGroup, { body: { name } }))

export const rename_group = (id: string, newName: string) =>
	Local.use((local) =>
		local.call(instanceGroups.renameInstanceGroup, { params: { id }, body: { name: newName } }),
	)

export const delete_group = (id: string) =>
	Local.use((local) => local.call(instanceGroups.deleteInstanceGroup, { params: { id } }))

export const set_group_order = (groupIds: ReadonlyArray<string>) =>
	Local.use((local) => local.call(instanceGroups.setInstanceGroupOrder, { body: [...groupIds] }))

export const set_group_memberships = (updates: ReadonlyArray<InstanceGroupMembershipUpdate>) =>
	Local.use((local) =>
		local.call(instanceGroups.setInstanceGroupMemberships, { body: [...updates] }),
	)
