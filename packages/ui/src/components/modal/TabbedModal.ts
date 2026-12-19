import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'
import { NewModal } from './NewModal.ts'

const IconSchema = Schema.declare((input: unknown): input is Icon => typeof input === 'function')

/** One tab of a `TabbedModal`, in its sidebar under `category`. */
export const TabbedModalTab = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	icon: IconSchema,
	category: Schema.optional(Schema.String),
	badge: Schema.optional(Schema.String),
})
export type TabbedModalTab = typeof TabbedModalTab.Type

const Message = UiSchema.TaggedEnum({
	Hid: {},
	AfterHid: {},
	ClickedTab: { value: Schema.String },
})

export const TabbedModalEvents = UiSchema.TaggedEnum({
	/** The user asked to close it. The parent sets `open` false. */
	Hide: {},
	AfterHide: {},
	/** The user picked a tab. The parent sets `selected`. */
	Selected: { value: Schema.String },
})

const BADGE_CLASS =
	'shrink-0 rounded-full bg-highlight-blue px-1.5 py-0.5 text-xs font-bold text-blue'

/**
 * A modal with its tabs in a sidebar and the selected one's `content` beside them, as the old
 * `TabbedModal` drew it on a wide window. The parent owns `open` and `selected`. The `footer`
 * slot goes under the tabs.
 */
export const TabbedModal = Html.component({
	name: 'TabbedModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		header: Schema.String,
		tabs: Schema.Array(TabbedModalTab),
		selected: Schema.String,
	}),
	model: Schema.Null,
	message: Message,
	events: TabbedModalEvents,
	slots: ['content', 'footer'],
}).make({
	init: () => null,
	update: {
		Hid: ($) => $.emit(TabbedModalEvents.Hide()),
		AfterHid: ($) => $.emit(TabbedModalEvents.AfterHide()),
		ClickedTab: ($, { value }) => $.emit(TabbedModalEvents.Selected({ value })),
	},
	view: (h) => {
		const { open, header, tabs, selected } = h.props
		return NewModal(h, {
			props: {
				open,
				header,
				maxWidth: '928px',
				width: '928px',
				noPadding: true,
				bodyClass: '!bg-surface-3 !rounded-xl',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: h.div
					.class(
						'relative grid h-[min(65vh,640px)] grid-cols-[250px_minmax(0,1fr)] overflow-hidden',
					)
					.children(
						h.div
							.class('relative flex min-h-0 min-w-0 flex-col gap-2 bg-surface-3 px-4 pt-4 pb-2')
							.children(
								h.div
									.attr('aria-hidden', 'true')
									.class(
										'pointer-events-none absolute inset-y-0 right-0 border-0 border-r border-solid border-surface-5',
									),
								h.nav
									.class('-mr-3 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-3 pb-4')
									.children(
										tabs.flatMap((tab, index) => {
											const isSelected = tab.value === selected
											const startsCategory =
												tab.category !== undefined && tab.category !== tabs[index - 1]?.category
											return [
												startsCategory &&
													h.div
														.key(`category-${tab.value}`)
														.class(
															'shrink-0 truncate pb-1.5 text-sm leading-5 font-extrabold text-secondary uppercase',
															index > 0 && 'mt-3',
														)
														.children(tab.category),
												h.button
													.key(tab.value)
													.attrs({
														type: 'button',
														'aria-current': isSelected ? 'page' : undefined,
													})
													.class(
														'flex min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg border-none px-4 py-2.5 text-left text-base leading-5 font-medium transition-all active:scale-[0.97]',
														isSelected
															? 'bg-button-bgSelected font-semibold text-button-textSelected'
															: 'bg-transparent text-primary hover:bg-surface-4 hover:text-contrast',
													)
													.on('click', Message.ClickedTab({ value: tab.value }))
													.children(
														tab.icon(h).class('size-5 shrink-0'),
														h.span.class('min-w-0 flex-1 truncate').children(tab.label),
														tab.badge !== undefined &&
															h.span.class(BADGE_CLASS).children(tab.badge),
													),
											]
										}),
									),
								h.slots.footer,
							),
						h.div
							.class('relative min-h-0 min-w-0 bg-surface-2')
							.children(
								h.div
									.class('absolute inset-0 overflow-y-auto overscroll-contain')
									.children(
										h.div.class('flow-root min-h-full px-6 pt-6 pb-6').children(h.slots.content),
									),
							),
					),
			},
		})
	},
})
