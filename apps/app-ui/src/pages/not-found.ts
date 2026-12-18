import { ButtonLink } from '@amberite/effect-ui/components/base/buttons/ButtonLink'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import * as Schema from 'effect/Schema'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'

const messages = defineMessages({
	title: { id: 'app.not-found.title', defaultMessage: 'Page not found' },
	description: {
		id: 'app.not-found.description',
		defaultMessage: "There's nothing at {path}.",
	},
	goHome: { id: 'app.not-found.go-home', defaultMessage: 'Go home' },
})

/** A path the App has no page for, with a way back home. */
export const NotFoundPage = Html.component({
	name: 'NotFoundPage',
	props: Schema.Struct({ path: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: ($) => $.model,
	head: () => [Head.title('Page not found')],
	view: (h) => {
		const { intl } = h.reads
		return PageLayout(h, {
			main: h.div.class('flex h-full items-center justify-center').children(
				EmptyState(h, {
					type: 'no-search-result',
					heading: intl.formatMessage(messages.title),
					description: intl.formatMessage(messages.description, { path: h.props.path }),
					actions: [
						ButtonLink(h, {
							href: AppRoute.Home.href({}),
							type: 'colored',
							color: 'brand',
						}).children(HomeIcon(h), intl.formatMessage(messages.goHome)),
					],
				}),
			),
		})
	},
})
