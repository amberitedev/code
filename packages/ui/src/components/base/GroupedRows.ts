import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** The drag's type, so a row only drops on groups and a dragged file never does. */
const ROW_TYPE = 'application/x-amberite-grouped-row'

export const GroupedRowsEvents = UiSchema.TaggedEnum({
	/** Rows were dropped on another group. Those already in it are left out. */
	Moved: { ids: Schema.Array(Schema.String), group: Schema.String },
})

const Message = UiSchema.TaggedEnum({
	StartedDrag: { id: Schema.String },
	EnteredGroup: { group: Schema.String },
	LeftGroup: { group: Schema.String },
	Dropped: { group: Schema.String },
	EndedDrag: {},
})

const RowGroup = Schema.Struct({
	id: Schema.String,
	rows: Schema.Array(Schema.String),
	/** False for a group rows can't be dropped on. */
	droppable: Schema.optional(Schema.Boolean),
})

// `draggable` can't set the drag's picture, so this does it as the browser starts one.
const ShowPreview = Mount.make('GroupedRowsPreview', {}, (preview: HTMLElement) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const onDragStart = (event: DragEvent) => {
				const row =
					event.target instanceof Element && event.target.closest('[data-grouped-row=selected]')
				if (row) event.dataTransfer?.setDragImage(preview, 24, 24)
			}
			document.addEventListener('dragstart', onDragStart)
			return () => document.removeEventListener('dragstart', onDragStart)
		}),
		() => Effect.never,
		(stop) => Effect.sync(stop),
	),
)

/**
 * Lets rows be dragged from one group to another, and draws nothing itself. Dragging a selected row
 * takes the whole selection along. The view puts `row(element, id)` on each row, `group(element, id)`
 * on each group's header or body, and `preview` on what follows the pointer while several are
 * dragged. `over` is the group that would take the drop. The owner applies `Moved`.
 */
export const GroupedRows = Html.component({
	name: 'GroupedRows',
	props: Schema.Struct({
		groups: Schema.Array(RowGroup),
		selected: Schema.Array(Schema.String),
		disabled: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		dragging: Schema.Array(Schema.String),
		over: Schema.NullOr(Schema.String),
	}),
	message: Message,
	events: GroupedRowsEvents,
	restore: false,
}).make({
	init: () => ({ dragging: [], over: null }),
	update: {
		StartedDrag: ($, { id }) => {
			const { groups, selected } = $.props
			return $.set({
				dragging: selected.includes(id)
					? groups.flatMap((group) => group.rows.filter((row) => selected.includes(row)))
					: [id],
				over: null,
			})
		},
		EnteredGroup: ($, { group }) => $.evolve({ over: group }),
		// Entering the next group can come before leaving this one.
		LeftGroup: ($, { group }) => ($.model.over === group ? $.evolve({ over: null }) : $.model),
		Dropped: ($, { group }) => {
			const inside = $.props.groups.find((each) => each.id === group)?.rows ?? []
			const ids = $.model.dragging.filter((id) => !inside.includes(id))
			const done = $.set({ dragging: [], over: null })
			return ids.length === 0 ? done : done.emit(GroupedRowsEvents.Moved({ ids, group }))
		},
		EndedDrag: ($) => $.set({ dragging: [], over: null }),
	},
	parts: (p, model) => {
		const { groups, selected, disabled = false } = p.props
		const canDrag = !disabled && groups.length > 1
		const over = groups.find((group) => group.id === model.over)
		const moves = model.dragging.some((id) => over?.rows.includes(id) === false)
		return {
			dragging: model.dragging,
			/** The group that would take the drop, if it would move anything. */
			over: moves ? model.over : null,
			row: p.part(['div', 'li', 'tr'], (element, id: string) =>
				canDrag
					? element
							.draggable({ [ROW_TYPE]: id }, { effectAllowed: 'move' })
							.attr('data-grouped-row', selected.includes(id) ? 'selected' : '')
							.on('dragstart', Message.StartedDrag({ id }))
							.on('dragend', Message.EndedDrag())
					: element,
			),
			group: p.part(['div', 'section', 'ul', 'tr'], (element, id: string) =>
				canDrag && groups.find((group) => group.id === id)?.droppable !== false
					? element
							.dropTarget({ accepts: [ROW_TYPE], dropEffect: 'move' })
							.on('dragenter', Message.EnteredGroup({ group: id }))
							.on('dragleave', Message.LeftGroup({ group: id }))
							.on('drop', Message.Dropped({ group: id }))
					: element,
			),
			/** Draw it only while more than one row is selected. It stays out of sight. */
			preview: p.part('div', (element) =>
				element
					.class('pointer-events-none fixed -left-[200vw] top-0')
					.attr('aria-hidden', 'true')
					.onMount(ShowPreview({})),
			),
		}
	},
})
