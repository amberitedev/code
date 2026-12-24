import * as Effect from 'effect/Effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'

const OpenApp = Mount.make('OpenApp', {}, (link: HTMLAnchorElement) =>
	Effect.sync(() => {
		location.href = link.href
		return Component.noop
	}),
)

/** The App accepts the same shape: at most nine letters, digits and dashes. */
const isCode = (code: string) => /^[A-Z0-9-]{1,9}$/.test(code)

/**
 * Where a Core's pairing link lands once the site has its domain; until then the Core prints an
 * `amberite://` one. It hands the code to the App on this computer, and shows it for typing in on
 * another. The built page has no code: the browser reads it from the address.
 */
export const ApprovePage = <M>(h: Html.H<M>, search: string | undefined) => {
	const code = search?.toUpperCase()
	return h.div
		.class('approve')
		.children(
			h.h1('Add this Core.'),
			code === undefined
				? h.p
						.class('lead')
						.children('Enter the code from your Core in the App under Settings, Cores, Add Core.')
				: isCode(code)
					? [
							h.p
								.class('lead')
								.children('Your Core is asking to join your account with this code.'),
							h.p.class('code').children(code),
							h.a
								.class('btn')
								.attr('href', `amberite://approve/${code}`)
								.onMount(OpenApp())
								.children('Open Amberite'),
							h.section(
								h.h2('Amberite is on another computer?'),
								h.p('Open it there, go to Settings, Cores, Add Core, and enter the code.'),
								h.h2('No Amberite yet?'),
								h.p(
									h.a.attr('href', AppRoute.App.href()).children('Download the App'),
									', sign in with Minecraft, then open this link again.',
								),
							),
						]
					: h.p
							.class('lead')
							.children(
								'This link has no valid code. Run ',
								h.code('copal login'),
								' on your Core for a new one.',
							),
		)
}
