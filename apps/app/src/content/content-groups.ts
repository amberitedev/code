import { type ContentGroup, type ContentRow, ProjectType } from '@amberite/contracts/engine'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'

import type { ContentEntry, ContentType } from './content.ts'

/** The longest name a group takes. */
export const MAX_GROUP_NAME = 256

/** The section of content in no group, and where a drop takes content out of its group. */
export const UNGROUPED = 'ungrouped'

/** A content type as the engine names it. */
export const engineType = (type: ContentType): ProjectType =>
	type === 'shader' ? 'shaderpack' : type

/** What a group holds this file by, as `ContentGroup` in the contract defines it. */
export const itemKey = ({ project_id, file_name }: ContentRow) =>
	project_id === null ? `file:${file_name.replace(/\.disabled$/i, '')}` : `project:${project_id}`

export const itemKeys = (entries: ReadonlyArray<ContentEntry>) => [
	...new Set(entries.map(({ row }) => itemKey(row))),
]

/** A change to an instance's groups. */
export const GroupChange = UiSchema.TaggedEnum({
	Create: { projectType: ProjectType, name: Schema.String, itemKeys: Schema.Array(Schema.String) },
	Rename: { groupId: Schema.String, name: Schema.String },
	Delete: { groupId: Schema.String },
	Order: { projectType: ProjectType, groupIds: Schema.Array(Schema.String) },
	/** Puts items in a group, or in none when `groupId` is null. */
	Move: {
		projectType: ProjectType,
		itemKeys: Schema.Array(Schema.String),
		groupId: Schema.NullOr(Schema.String),
	},
})
export type GroupChange = typeof GroupChange.Type

/**
 * The groups once `change` lands, shown until the engine's own arrive. A new group has no id
 * before the engine gives it one, so it only shows then.
 */
export const applyGroupChange = (
	groups: ReadonlyArray<ContentGroup>,
	change: GroupChange,
): ReadonlyArray<ContentGroup> =>
	GroupChange.match(change, {
		Create: () => groups,
		Rename: ({ groupId, name }) =>
			groups.map((group) => (group.id === groupId ? { ...group, name } : group)),
		Delete: ({ groupId }) => groups.filter((group) => group.id !== groupId),
		Order: ({ projectType, groupIds }) => {
			const ordered = groups
				.filter((group) => group.projectType === projectType)
				.sort((a, b) => groupIds.indexOf(a.id) - groupIds.indexOf(b.id))
			return groups.map((group) =>
				group.projectType === projectType ? (ordered.shift() ?? group) : group,
			)
		},
		Move: ({ projectType, itemKeys, groupId }) =>
			groups.map((group) => {
				if (group.projectType !== projectType) return group
				const kept = group.itemKeys.filter((key) => !itemKeys.includes(key))
				return { ...group, itemKeys: group.id === groupId ? [...kept, ...itemKeys] : kept }
			}),
	})

/** The first free name for a new group, counting on from how many there are. */
export const newGroupName = (
	groups: ReadonlyArray<ContentGroup>,
	nameOf: (number: number) => string,
) => {
	const taken = new Set(groups.map((group) => group.name.trim().toLowerCase()))
	let number = groups.length + 1
	while (taken.has(nameOf(number).toLowerCase())) number++
	return nameOf(number)
}

/** The ids of `groups` with one of them moved past its neighbour. */
export const shiftGroup = (groups: ReadonlyArray<ContentGroup>, groupId: string, by: -1 | 1) => {
	const ids = groups.map((group) => group.id)
	const from = ids.indexOf(groupId)
	const other = ids[from + by]
	if (from === -1 || other === undefined) return null
	ids[from] = other
	ids[from + by] = groupId
	return ids
}
