import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AccountWindows, ClosedSignIn } from '../windows.ts'
import { AlsoYoursModal } from './AlsoYoursModal.ts'
import { SignInModal } from './SignInModal.ts'

const Message = UiSchema.TaggedEnum({ Closed: {} })

/** Draws what {@link AccountWindows} has open. The shell has one. */
export const SignInWindow = Html.component({
	name: 'SignInWindow',
	model: Schema.Null,
	message: Message,
	reads: { windows: AccountWindows },
}).make({
	init: () => null,
	update: { Closed: ($) => $.send(AccountWindows, ClosedSignIn()) },
	view: (h) => {
		const { signIn } = h.reads.windows
		return h.div.class('contents').children(
			SignInModal(h, {
				props: { open: signIn !== null, required: signIn?.required ?? false },
				onEmit: { Hide: () => Message.Closed(), SignedIn: () => Message.Closed() },
			}),
			AlsoYoursModal(h, {}),
		)
	},
})
