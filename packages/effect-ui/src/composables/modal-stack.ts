import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { dismissFloatingMenus } from '../providers/floating-menu.ts'
import { dismissTooltip } from '../providers/tooltip.ts'

export const MODAL_STACK_BASE_Z = 100
export const MODAL_STACK_STEP_Z = 10
export const MODAL_OVERLAY_Z_OFFSET = 19
export const MODAL_TAURI_Z_OFFSET = 20
export const MODAL_CONTAINER_Z_OFFSET = 21

export const getModalStackZBase = (stackDepth: number) =>
	MODAL_STACK_BASE_Z + stackDepth * MODAL_STACK_STEP_Z

// One stack per document, as the old one kept on `globalThis` for every copy of `@modrinth/ui`.
const stacks = new WeakMap<Document, Array<symbol>>()

/** The open modals of a document, oldest first. Only the topmost answers Escape and Tab. */
export const modalStack = (document: Document) => {
	let stack = stacks.get(document)
	if (stack === undefined) stacks.set(document, (stack = []))
	return stack
}

export const pushModal = (document: Document, id: symbol) => {
	const stack = modalStack(document)
	if (stack.includes(id)) return
	dismissTooltip()
	dismissFloatingMenus()
	stack.push(id)
}

export const popModal = (document: Document, id: symbol) => {
	const stack = modalStack(document)
	const index = stack.indexOf(id)
	if (index !== -1) stack.splice(index, 1)
}

export const isTopmostModal = (document: Document, id: symbol) => {
	const stack = modalStack(document)
	return stack.length === 0 || stack.at(-1) === id
}

export const modalStackSize = (document: Document) => modalStack(document).length

export const ModalStackChange = UiSchema.TaggedEnum({ Counted: { count: Schema.Number } })

/**
 * How many modals are open, for `useModalStack().hasModal`: `reads: { modals: ModalCount }`.
 * NewModal reports each change.
 */
export const ModalCount = Component.sharedKey({
	name: 'ModalCount',
	schema: Schema.Number,
	message: ModalStackChange,
	receives: ['Counted'],
})

/** Owns the open-modal count for everything `view` draws. It adds no element. */
export const ProvideModalStack = Html.component({
	name: 'ModalCount',
	model: Schema.Number,
	message: ModalStackChange,
	shares: {
		key: ModalCount,
		value: ({ model }) => model,
		schema: Schema.Number,
		receives: ['Counted'],
	},
	restore: false,
}).make({
	init: () => 0,
	update: (_, { count }) => count,
	parts: () => ({}),
})
