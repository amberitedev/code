import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { View } from 'effect/ui'
import { Html, HtmlServer } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'
import { describe, it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { Tooltip } from './Tooltip.ts'

const render = (view: (h: Html.H<never>) => View.Content<never>) =>
	Effect.map(
		HtmlServer.renderToHtml(
			Html.component({ name: 'Host', model: Schema.Null, message: Schema.Never }).make({
				init: () => null,
				update: ($) => $.model,
				view,
			}),
			{},
		),
		({ html }) => html,
	)

describe('Tooltip', () => {
	it.effect('draws its trigger', () =>
		Effect.gen(function* () {
			const html = yield* render((h) =>
				Tooltip(h, { text: 'Home', trigger: h.button.class('nav').children('H') }),
			)
			expect(html).toMatch(/<button class="nav"[^>]*>H<\/button>/)
		}),
	)

	it.effect('measures a truncated trigger', () =>
		Effect.gen(function* () {
			const html = yield* render((h) =>
				Tooltip(h, { text: 'Long name', truncated: true, trigger: h.button.children('Long name') }),
			)
			expect(html).toContain('Long name</button>')
		}),
	)

	// A notification's or a modal's close button is already a kit part when the tooltip gets it.
	it.effect('stacks on a trigger another kit part already decorates', () =>
		Effect.gen(function* () {
			const html = yield* render((h) =>
				Dialog(h, {
					props: { open: true },
					view: (dialog) =>
						h.div.children(
							Tooltip(h, { text: 'Close', trigger: dialog.close(h.button.class('close')) }),
						),
				}),
			)
			expect(html).toContain('class="close"')
		}),
	)
})
