import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const WindowsMessage = UiSchema.TaggedEnum({
	/** `required` says that what they were doing needs an account. */
	OpenedSignIn: { required: Schema.Boolean },
	ClosedSignIn: {},
})

/** A closed window keeps what it showed, which it still draws as it fades out. */
const WindowsValue = Schema.Struct({
	signIn: Schema.Struct({ open: Schema.Boolean, required: Schema.Boolean }),
})

const RECEIVES = ['OpenedSignIn', 'ClosedSignIn'] as const

/**
 * The sign-in window. The shell draws it, since most signed-out views that open it go away once
 * someone signs in.
 */
export const AccountWindows = Component.sharedKey({
	name: 'AccountWindows',
	schema: WindowsValue,
	message: WindowsMessage,
	receives: RECEIVES,
})
export const { OpenedSignIn, ClosedSignIn } = WindowsMessage

/** Owns which account windows are open, for everything `view` draws. It adds no element. */
export const ProvideAccountWindows = Html.component({
	name: 'AccountWindows',
	model: WindowsValue,
	message: WindowsMessage,
	shares: {
		key: AccountWindows,
		value: ({ model }) => model,
		schema: WindowsValue,
		receives: RECEIVES,
	},
}).make({
	init: () => ({ signIn: { open: false, required: false } }),
	update: {
		OpenedSignIn: ($, { required }) => $.set({ signIn: { open: true, required } }),
		ClosedSignIn: ($) => $.set({ signIn: { ...$.model.signIn, open: false } }),
	},
	parts: () => ({}),
})
