import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Schema from 'effect/Schema'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PageLayout } from '../shell/page-layout.ts'

const messages = defineMessages({
	title: { id: 'app.not-found.title', defaultMessage: 'Page not found' },
})

/** A path the App has no page for, drawn as Modrinth draws a user it cannot find. */
export const NotFoundPage = Html.component({
	name: 'NotFoundPage',
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: ($) => $.model,
	head: () => [Head.title('Page not found')],
	view: (h) =>
		PageLayout(h, {
			main: h.div.class('w-full p-2').children(
				h.div.class('flex min-h-[24rem] items-center justify-center p-6').children(
					EmptyState(h, {
						type: 'error',
						heading: h.reads.intl.formatMessage(messages.title),
					}),
				),
			),
		}),
})
