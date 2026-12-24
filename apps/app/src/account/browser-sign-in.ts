import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const BrowserSignInMessage = UiSchema.TaggedEnum({
	Started: { addAccount: Schema.Boolean },
	Ended: {},
})

const BrowserSignInValue = Schema.Struct({
	open: Schema.Boolean,
	/** Keeps the signed-in account while another is added. */
	addAccount: Schema.Boolean,
	/** Counts the sign-ins, so each one starts its dialog afresh. */
	run: Schema.Number,
})

/**
 * Signing in to Modrinth through the browser. A button that only signs in starts it with
 * `$.send(BrowserSignIn, StartedBrowserSignIn({ addAccount: false }))`, and the shell shows the
 * "Signing in" dialog.
 */
export const BrowserSignIn = Component.sharedKey({
	name: 'BrowserSignIn',
	schema: BrowserSignInValue,
	message: BrowserSignInMessage,
	receives: ['Started', 'Ended'],
})
export const { Started: StartedBrowserSignIn, Ended: EndedBrowserSignIn } = BrowserSignInMessage

/** Owns the one browser sign-in for everything `view` draws. It adds no element. */
export const ProvideBrowserSignIn = Html.component({
	name: 'BrowserSignIn',
	model: BrowserSignInValue,
	message: BrowserSignInMessage,
	shares: {
		key: BrowserSignIn,
		value: ({ model }) => model,
		schema: BrowserSignInValue,
		receives: ['Started', 'Ended'],
	},
}).make({
	init: () => ({ open: false, addAccount: false, run: 0 }),
	update: {
		Started: ($, { addAccount }) => $.set({ open: true, addAccount, run: $.model.run + 1 }),
		Ended: ($) => $.evolve({ open: false }),
	},
	parts: () => ({}),
})
