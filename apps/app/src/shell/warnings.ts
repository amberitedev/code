import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { MinecraftUnreachable } from '@amberite/contracts/accounts'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { RpcClientError } from 'effect/rpc'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Query, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	warning: { id: 'app.notification.warning', defaultMessage: 'Warning' },
	authUnreachableHeader: {
		id: 'app.auth-servers.unreachable.header',
		defaultMessage: 'Cannot reach authentication servers',
	},
	authUnreachableBody: {
		id: 'app.auth-servers.unreachable.body',
		defaultMessage:
			'Minecraft authentication servers may be down right now. Check your internet connection and try again later.',
	},
})

const Message = UiSchema.TaggedEnum({ Warned: { message: Schema.String } })

/** Shows each warning the engine raises, such as a skin Mojang refused, as a notification. */
export const Warnings = Html.component({
	name: 'Warnings',
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		Warned: ($, { message }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.warning),
						text: message,
						type: 'warning',
					},
				}),
			),
	},
	subscriptions: () => [
		Subscription.make('warnings', null, () =>
			Stream.unwrap(Effect.map(Engine, (engine) => engine.WatchWarnings())).pipe(
				Stream.map(({ message }) => Message.Warned({ message })),
				Stream.catchCause((cause) =>
					Stream.fromEffect(Effect.logWarning('Stopped following warnings', cause)).pipe(
						Stream.drain,
					),
				),
			),
		),
	],
	view: (h) => h.div.class('hidden'),
})

class AuthServersReachable extends Query.Service<AuthServersReachable>()(
	'shell/AuthServersReachable',
	{
		success: Schema.Void,
		error: Schema.Union([Schema.instanceOf(RpcClientError.RpcClientError), MinecraftUnreachable]),
		staleTime: '5 minutes',
		refetchInterval: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.CheckMinecraftReachable()),
	)
}

/** Says above the page that Minecraft's sign-in servers do not answer, while they don't. */
const AuthServersWarningNoDeps = Html.component({
	name: 'AuthServersWarning',
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
	queries: { reachable: { query: AuthServersReachable, args: () => ({}) } },
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) => {
		const { formatMessage } = h.reads.intl
		const unreachable = Option.exists(
			AsyncResult.error(h.queries.reachable),
			(error) => error._tag === 'MinecraftUnreachable',
		)
		return h.div.class('contents').children(
			unreachable &&
				Admonition(h, {
					type: 'warning',
					header: formatMessage(messages.authUnreachableHeader),
					body: formatMessage(messages.authUnreachableBody),
				}).class('m-6 mb-0'),
		)
	},
})

export const AuthServersWarning = AuthServersWarningNoDeps.pipe(
	Component.provide(AuthServersReachable.layer),
)
