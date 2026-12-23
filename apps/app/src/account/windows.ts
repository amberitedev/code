import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const WindowsMessage = UiSchema.TaggedEnum({
	/** `required` says that what they were doing needs an account. */
	OpenedSignIn: { required: Schema.Boolean },
	ClosedSignIn: {},
	/** Asks which other launcher accounts are theirs, after the first sign-in with this one. */
	AskedAlsoYours: { minecraftId: Schema.String },
	AnsweredAlsoYours: {},
})

const WindowsValue = Schema.Struct({
	signIn: Schema.NullOr(Schema.Struct({ required: Schema.Boolean })),
	alsoYours: Schema.NullOr(Schema.String),
})

const RECEIVES = ['OpenedSignIn', 'ClosedSignIn', 'AskedAlsoYours', 'AnsweredAlsoYours'] as const

/**
 * The sign-in window and the question after a first sign-in. The shell draws them, since most
 * signed-out views that open the window go away once someone signs in.
 */
export const AccountWindows = Component.sharedKey({
	name: 'AccountWindows',
	schema: WindowsValue,
	message: WindowsMessage,
	receives: RECEIVES,
})
export const { OpenedSignIn, ClosedSignIn, AskedAlsoYours, AnsweredAlsoYours } = WindowsMessage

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
	init: () => ({ signIn: null, alsoYours: null }),
	update: {
		OpenedSignIn: ($, { required }) => $.set({ ...$.model, signIn: { required } }),
		ClosedSignIn: ($) => $.set({ ...$.model, signIn: null }),
		AskedAlsoYours: ($, { minecraftId }) => $.set({ ...$.model, alsoYours: minecraftId }),
		AnsweredAlsoYours: ($) => $.set({ ...$.model, alsoYours: null }),
	},
	parts: () => ({}),
})
