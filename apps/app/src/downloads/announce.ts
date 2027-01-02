import * as Schema from 'effect/Schema'

export const Section = Schema.Literals(['active', 'attention', 'complete'])

/** Where every task stood the last time the Tasks button looked. */
export const Seen = Schema.Struct({
	/** The lists that had loaded: what a list holds when it loads is not news. */
	lists: Schema.Array(Schema.String),
	sections: Schema.Record(Schema.String, Section),
})

export const Announcement = Schema.Struct({
	kind: Schema.Literals(['started', 'finished', 'failed']),
	id: Schema.String,
})

/** The tasks of one engine, or of the App itself. */
export interface TaskList {
	readonly list: string
	readonly tasks: ReadonlyArray<{
		readonly id: string
		readonly section: typeof Section.Type
		/** It is being undone, which the user asked for. */
		readonly canceling: boolean
	}>
}

/** How long the button shows each, in milliseconds. */
export const ANNOUNCED_MS = { started: 2400, finished: 2000, failed: 2800 } satisfies Record<
	(typeof Announcement.Type)['kind'],
	number
>

/** The most important change since `seen`: a failure, then a finish, then a start. */
export const announcementOf = (
	seen: typeof Seen.Type,
	lists: ReadonlyArray<TaskList>,
): typeof Announcement.Type | null => {
	const moved = lists
		.filter(({ list }) => seen.lists.includes(list))
		.flatMap(({ tasks }) => tasks)
		.filter(({ id, section, canceling }) => !canceling && seen.sections[id] !== section)
	const failed = moved.find(({ section }) => section === 'attention')
	if (failed) return { kind: 'failed', id: failed.id }
	const finished = moved.find(
		({ id, section }) => section === 'complete' && seen.sections[id] === 'active',
	)
	if (finished) return { kind: 'finished', id: finished.id }
	const started = moved.find(({ section }) => section === 'active')
	return started ? { kind: 'started', id: started.id } : null
}

/** `seen` after looking at `lists`. A list that is away, such as an offline Core's, stays known. */
export const see = (seen: typeof Seen.Type, lists: ReadonlyArray<TaskList>): typeof Seen.Type => ({
	lists: [...new Set([...seen.lists, ...lists.map(({ list }) => list)])],
	sections: {
		...seen.sections,
		...Object.fromEntries(
			lists.flatMap(({ tasks }) => tasks.map(({ id, section }) => [id, section])),
		),
	},
})
