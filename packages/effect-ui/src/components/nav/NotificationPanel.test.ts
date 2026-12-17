import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { TestHtmlHost } from 'effect/ui/html/testing'
import { ToastProvider } from 'effect/ui/kit'
import { Locator, TestHost } from 'effect/ui/testing'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import {
	NotificationChange,
	Notifications,
	ProvideNotifications,
} from '../../providers/notifications.ts'
import { NotificationPanel } from './NotificationPanel.ts'

const SenderMessage = UiSchema.TaggedEnum({ ClickedAdd: {} })

const Sender = Html.component({
	name: 'Sender',
	model: Schema.Number,
	message: SenderMessage,
}).make({
	init: () => 0,
	update: ($) =>
		$.set($.model + 1).send(
			Notifications,
			NotificationChange.Added({ notification: { title: `Notice ${$.model}` } }),
		),
	view: (h) => h.button.on('click', SenderMessage.ClickedAdd()).children('Add'),
})

const App = Html.component({ name: 'App', model: Schema.Null, message: Schema.Never }).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		ToastProvider(h, {
			view: (toastProvider) =>
				ProvideNotifications(h, {
					props: { open: toastProvider.toasts.map(({ id }) => id) },
					view: (notifications) =>
						h.div.children(Sender(h, {}), NotificationPanel(h, toastProvider, notifications, {})),
				}),
		}),
})

it.effect('shows two notifications at once', () =>
	Effect.gen(function* () {
		const root = yield* TestHost.mount(App, {})
		yield* TestHost.settle
		Locator.fire(root.get(Locator.text('Add')), 'click')
		yield* TestHost.settle
		Locator.fire(root.get(Locator.text('Add')), 'click')
		yield* TestHost.settle
		expect(root.text()).toContain('Notice 0')
		expect(root.text()).toContain('Notice 1')
	}).pipe(Effect.scoped, Effect.provide(Layer.merge(TestHost.layer(), TestHtmlHost.layer()))),
)
