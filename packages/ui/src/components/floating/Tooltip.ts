import './Tooltip.css'

import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema, View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tooltip as KitTooltip, TooltipSide } from 'effect/ui/kit'

import { truncatedTooltip } from '../../utils/truncate.ts'

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	MeasuredTrigger: { truncated: Schema.Boolean },
})

// Reports whether the trigger's text is cut off, again whenever its size changes.
const MeasureTruncation = Mount.makeStream(
	'MeasureTooltipTruncation',
	{ args: {} },
	(trigger: HTMLElement) =>
		Stream.callback<boolean>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const observer = new ResizeObserver(() =>
						Queue.offerUnsafe(queue, truncatedTooltip(trigger, 'x') !== undefined),
					)
					observer.observe(trigger)
					return observer
				}),
				(observer) => Effect.sync(() => observer.disconnect()),
			),
		).pipe(Stream.changes),
)

/**
 * The kit's Tooltip, keeping its own `open`, so a trigger's owner adds a tooltip without a Model
 * field for it. With `truncated`, it shows only while the trigger's text is cut off.
 */
const OwnedTooltip = Html.component({
	name: 'Tooltip',
	props: Schema.Struct({
		side: Schema.optional(TooltipSide),
		delay: Schema.optional(Schema.Number),
		disabled: Schema.optional(Schema.Boolean),
		truncated: Schema.optional(Schema.Boolean),
		interactive: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ open: Schema.Boolean, truncated: Schema.Boolean }),
	message: Message,
	restore: false,
}).make({
	init: () => ({ open: false, truncated: false }),
	update: {
		RequestedOpen: ($) => $.evolve({ open: true }),
		RequestedClose: ($) => $.evolve({ open: false }),
		MeasuredTrigger: ($, { truncated }) => $.evolve({ truncated }),
	},
	parts: (p, model) => {
		// A part can't apply another part inside itself, so the measuring is a part of its own,
		// stacked on the element after the kit's trigger.
		const measure = p.part(['button', 'a'], (b) =>
			b.onMount(
				MeasureTruncation({}).pipe(
					Mount.map((truncated) => Message.MeasuredTrigger({ truncated })),
				),
			),
		)
		return p.child(KitTooltip, {
			props: {
				open: model.open,
				disabled: p.props.disabled === true || (p.props.truncated === true && !model.truncated),
				side: p.props.side ?? 'top',
				delay: p.props.delay ?? 300,
				sideOffset: 8,
				collisionPadding: 8,
				disableHoverablePopup: p.props.interactive !== true,
				// The old tooltips stayed through a click, such as on a rail item that opens a page.
				closeOnClick: false,
			},
			onEmit: {
				RequestedOpen: () => Message.RequestedOpen(),
				RequestedClose: () => Message.RequestedClose(),
			},
			parts: (tooltip) => ({
				...tooltip,
				trigger: View.wrapPart(
					tooltip.trigger,
					<B extends View.PartTarget<'a' | 'button'>>(element: B) =>
						p.props.truncated === true
							? measure(tooltip.trigger(element))
							: tooltip.trigger(element),
				),
			}),
		})
	},
})

/**
 * `trigger` with a tooltip that shows `text` while it is hovered or keyboard-focused. Nothing
 * (null, undefined or '') shows no tooltip. Tooltips below the App's `TooltipProvider` open at
 * once while another has just been open. Two under one parent each need a `key`.
 *
 * `Tooltip(h, { key: 'close', text: 'Close', trigger: IconButton(h, ...).on('click', ...) })`
 */
export const Tooltip = <M, B extends View.PartTarget<'a' | 'button'>>(
	h: Html.H<M>,
	options: {
		readonly key?: string | undefined
		readonly text: string | null | undefined
		/** Drawn in the popup in place of `text`. */
		readonly content?: View.Content<M, never> | undefined
		readonly trigger: B
		readonly side?: TooltipSide | undefined
		readonly delay?: number | undefined
		/** Shows only while the trigger's text is cut off. */
		readonly truncated?: boolean | undefined
		/** The pointer can move onto the popup, such as to select its text. */
		readonly interactive?: boolean | undefined
		/** Classes for the popup, such as a wider `max-w-*`. */
		readonly class?: string | undefined
	},
) =>
	OwnedTooltip(h, {
		...(options.key === undefined ? {} : { key: options.key }),
		props: {
			side: options.side,
			delay: options.delay,
			disabled: !options.text,
			truncated: options.truncated,
			interactive: options.interactive,
		},
		// `contents`, so the trigger lays out as its parent's child.
		view: (tooltip) =>
			h.span
				.class('contents')
				.children(
					tooltip.trigger(options.trigger),
					tooltip
						.positioner(h.div.class('tooltip-positioner'))
						.children(
							tooltip
								.popup(
									h.div.class(
										'tooltip-popup relative rounded-lg border border-solid border-surface-5 bg-surface-3 px-3 py-1.5 text-sm font-medium text-contrast card-shadow',
										options.class,
									),
								)
								.children(
									options.content ?? options.text,
									tooltip.arrow(
										h.div.class(
											'tooltip-arrow size-2 border-0 border-b border-r border-solid border-surface-5 bg-surface-3',
										),
									),
								),
						),
				),
	})
