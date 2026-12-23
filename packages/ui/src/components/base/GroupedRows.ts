import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** The drag's type, so a row only drops on groups and a dragged file never does. */
const ROW_TYPE = 'application/x-amberite-grouped-row'

export const GroupedRowsEvents = UiSchema.TaggedEnum({
	/** Rows were dropped on another group. Those already in it are left out. */
	Moved: {
		ids: Schema.Array(Schema.String),
		group: Schema.String,
		/** Alt was held, with `copyable`: they stay in their own groups too. */
		copy: Schema.Boolean,
	},
})

const HeldRows = Schema.Struct({
	/** Where the pointer took hold, in the window. */
	x: Schema.Number,
	y: Schema.Number,
	/** The dragged rows in sight and where they were, the one under the pointer first. */
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			left: Schema.Number,
			top: Schema.Number,
			width: Schema.Number,
		}),
	),
})
export type HeldRows = typeof HeldRows.Type

const Message = UiSchema.TaggedEnum({
	StartedDrag: { id: Schema.String },
	EnteredGroup: { group: Schema.String },
	LeftGroup: { group: Schema.String },
	Dropped: { group: Schema.String },
	EndedDrag: {},
	TookHold: { held: HeldRows },
	HeldAlt: { held: Schema.Boolean },
})

const RowGroup = Schema.Struct({
	id: Schema.String,
	rows: Schema.Array(Schema.String),
	/** False for a group rows can't be dropped on. */
	droppable: Schema.optional(Schema.Boolean),
})

const EMPTY_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

const inSight = ({ width, height, left, right, top, bottom }: DOMRect) =>
	width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight

// The browser's own drag picture is a still image, so it is replaced by an empty one and the
// preview follows the pointer itself. No key events come during a drag, only `dragover` tells of Alt.
const FollowDrag = Mount.makeStream('GroupedRowsPreview', {}, (preview: HTMLElement) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const empty = new Image()
				empty.src = EMPTY_IMAGE
				let active = false
				let copying = false
				const start = (event: DragEvent) => {
					const root = preview.parentElement
					const held =
						event.target instanceof Element
							? event.target.closest<HTMLElement>('[data-grouped-row]')
							: null
					if (held === null || root === null || !root.contains(held)) return
					event.dataTransfer?.setDragImage(empty, 0, 0)
					active = true
					copying = false
					const others =
						held.dataset['groupedRow'] === 'selected'
							? Array.from(
									root.querySelectorAll<HTMLElement>('[data-grouped-row=selected]'),
								).filter((row) => row !== held)
							: []
					const rows = [held, ...others].flatMap((row) => {
						const rect = row.getBoundingClientRect()
						const id = row.dataset['groupedRowId']
						return id === undefined || !inSight(rect)
							? []
							: [{ id, left: rect.left, top: rect.top, width: rect.width }]
					})
					Queue.offerUnsafe(
						queue,
						Message.TookHold({ held: { x: event.clientX, y: event.clientY, rows } }),
					)
				}
				const follow = (event: DragEvent) => {
					if (!active) return
					preview.style.setProperty('--drag-x', `${event.clientX}px`)
					preview.style.setProperty('--drag-y', `${event.clientY}px`)
					// Changing the page as the drag starts can end it, so the preview shows from here on.
					if (!preview.matches(':popover-open')) preview.showPopover()
					if (event.altKey === copying) return
					copying = event.altKey
					Queue.offerUnsafe(queue, Message.HeldAlt({ held: copying }))
				}
				const end = () => {
					if (!active) return
					active = false
					preview.hidePopover()
				}
				// A dragged row that left the page gets no `dragend`; the pointer moves again after one.
				const lost = (event: PointerEvent) => {
					if (!active || event.buttons !== 0) return
					end()
					Queue.offerUnsafe(queue, Message.EndedDrag())
				}
				document.addEventListener('dragstart', start)
				document.addEventListener('dragover', follow, true)
				document.addEventListener('drop', end, true)
				document.addEventListener('dragend', end, true)
				document.addEventListener('pointermove', lost)
				return () => {
					document.removeEventListener('dragstart', start)
					document.removeEventListener('dragover', follow, true)
					document.removeEventListener('drop', end, true)
					document.removeEventListener('dragend', end, true)
					document.removeEventListener('pointermove', lost)
				}
			}),
			(stop) => Effect.sync(stop),
		),
	),
)

const idle = { dragging: [], over: null, held: null, alt: false }

/**
 * Lets rows be dragged from one group to another; a selected row takes the whole selection along.
 * The view puts `row(element, id)` on each row, `group(element, id)` on each group's header or body,
 * and `preview` on a child of its root, to draw `DragPreviewStack` in while there is `held`. `over`
 * is the group that would take the drop. The owner applies `Moved`.
 */
export const GroupedRows = Html.component({
	name: 'GroupedRows',
	props: Schema.Struct({
		groups: Schema.Array(RowGroup),
		selected: Schema.Array(Schema.String),
		disabled: Schema.optional(Schema.Boolean),
		/** Alt copies the rows to the group. */
		copyable: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		dragging: Schema.Array(Schema.String),
		over: Schema.NullOr(Schema.String),
		held: Schema.NullOr(HeldRows),
		alt: Schema.Boolean,
	}),
	message: Message,
	events: GroupedRowsEvents,
	restore: false,
}).make({
	init: () => idle,
	update: {
		StartedDrag: ($, { id }) => {
			const { groups, selected } = $.props
			return $.set({
				...idle,
				dragging: selected.includes(id)
					? groups.flatMap((group) => group.rows.filter((row) => selected.includes(row)))
					: [id],
			})
		},
		EnteredGroup: ($, { group }) => $.evolve({ over: group }),
		// Entering the next group can come before leaving this one.
		LeftGroup: ($, { group }) => ($.model.over === group ? $.evolve({ over: null }) : $.model),
		Dropped: ($, { group }) => {
			const inside = $.props.groups.find((each) => each.id === group)?.rows ?? []
			const ids = $.model.dragging.filter((id) => !inside.includes(id))
			const copy = $.props.copyable === true && $.model.alt
			const done = $.set(idle)
			return ids.length === 0 ? done : done.emit(GroupedRowsEvents.Moved({ ids, group, copy }))
		},
		EndedDrag: ($) => $.set(idle),
		TookHold: ($, { held }) => ($.model.dragging.length === 0 ? $.model : $.evolve({ held })),
		HeldAlt: ($, { held }) => ($.model.dragging.length === 0 ? $.model : $.evolve({ alt: held })),
	},
	parts: (p, model) => {
		const { groups, selected, disabled = false, copyable = false } = p.props
		const copying = copyable && model.alt
		const canDrag = !disabled && groups.length > 1
		const over = groups.find((group) => group.id === model.over)
		const moves = model.dragging.some((id) => over?.rows.includes(id) === false)
		return {
			dragging: model.dragging,
			/** The group that would take the drop, if it would move anything. */
			over: moves ? model.over : null,
			/** The group under the pointer, even if it would not take the drop. */
			hovered: model.over,
			held: model.held,
			copying,
			row: p.part(['div', 'li', 'tr'], (element, id: string) =>
				canDrag
					? element
							.draggable({ [ROW_TYPE]: id }, { effectAllowed: copyable ? 'copyMove' : 'move' })
							.attrs({
								'data-grouped-row': selected.includes(id) ? 'selected' : '',
								'data-grouped-row-id': id,
							})
							.on('dragstart', Message.StartedDrag({ id }))
							.on('dragend', Message.EndedDrag())
					: element,
			),
			group: p.part(['div', 'section', 'ul', 'tr'], (element, id: string) =>
				canDrag && groups.find((group) => group.id === id)?.droppable !== false
					? element
							.dropTarget({ accepts: [ROW_TYPE], dropEffect: copying ? 'copy' : 'move' })
							.on('dragenter', Message.EnteredGroup({ group: id }))
							.on('dragleave', Message.LeftGroup({ group: id }))
							.on('drop', Message.Dropped({ group: id }))
					: element,
			),
			/** Keep it drawn. It shows only during a drag, with the pointer at `--drag-x`, `--drag-y`. */
			preview: p.part('div', (element) =>
				canDrag
					? element
							.class(
								'pointer-events-none fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden border-0 bg-transparent p-0 text-primary',
							)
							.attrs({ popover: 'manual', 'aria-hidden': 'true' })
							.onMount(FollowDrag({}))
					: element,
			),
		}
	},
})
