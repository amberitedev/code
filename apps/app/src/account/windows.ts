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

/** A closed window keeps what it showed, which it still draws as it fades out. */
const WindowsValue = Schema.Struct({
	signIn: Schema.Struct({ open: Schema.Boolean, required: Schema.Boolean }),
	alsoYours: Schema.Struct({ open: Schema.Boolean, minecraftId: Schema.NullOr(Schema.String) }),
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
	init: () => ({
		signIn: { open: false, required: false },
		alsoYours: { open: false, minecraftId: null },
	}),
	update: {
		OpenedSignIn: ($, { required }) => $.set({ ...$.model, signIn: { open: true, required } }),
		ClosedSignIn: ($) => $.set({ ...$.model, signIn: { ...$.model.signIn, open: false } }),
		AskedAlsoYours: ($, { minecraftId }) =>
			$.set({ ...$.model, alsoYours: { open: true, minecraftId } }),
		AnsweredAlsoYours: ($) =>
			$.set({ ...$.model, alsoYours: { ...$.model.alsoYours, open: false } }),
	},
	parts: () => ({}),
})
