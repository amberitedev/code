import { Cores } from '@amberite/client-runtime/core'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { answer } from '../servers.ts'

const messages = defineMessages({
	send: { id: 'servers.console.send-command', defaultMessage: 'Send a command' },
	notRunning: { id: 'servers.console.not-running', defaultMessage: 'Server is not running' },
	failed: { id: 'servers.console.send-failed', defaultMessage: 'Could not send the command' },
})

const Message = UiSchema.TaggedEnum({
	UpdatedCommand: { command: Schema.String },
	SubmittedCommand: {},
	SentCommand: {},
	FailedCommand: { command: Schema.String, message: Schema.String },
})

export class SendServerCommand extends Command.Service<SendServerCommand>()('servers/SendCommand', {
	args: { coreId: Schema.String, serverId: Schema.String, command: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, command }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.SendCommand({ serverId, command })),
					).pipe(
						answer(
							() => Message.SentCommand(),
							(message) => Message.FailedCommand({ command, message }),
						),
					),
		),
	)
}

/** The bar under a server's console that types a line into it. */
export const CommandInput = Html.component({
	name: 'CommandInput',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		running: Schema.Boolean,
		/** Its Core can be reached. */
		connected: Schema.Boolean,
	}),
	model: Schema.Struct({ command: Schema.String }),
	message: Message,
	reads: { intl: I18n },
})
	.make({
		init: () => ({ command: '' }),
		update: {
			UpdatedCommand: ($, { command }) => $.evolve({ command }),
			SubmittedCommand: ($) => {
				const command = $.model.command.trim()
				if (command === '') return $.model
				const { coreId, serverId } = $.props
				return $.evolve({ command: '' }).run(SendServerCommand.make({ coreId, serverId, command }))
			},
			SentCommand: ($) => $.model,
			FailedCommand: ($, { command, message }) =>
				// What failed goes back in the line, unless something else was typed since.
				$.evolve({ command: (typed) => (typed === '' ? command : typed) }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: message,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) =>
			h.form
				.class(
					'shrink-0 border-x-0 border-b-0 border-t border-solid border-(--color-divider-dark) bg-surface-3 p-4',
				)
				.on('submit', Message.SubmittedCommand())
				.children(
					Input(h, {
						key: 'command',
						value: model.command,
						icon: TerminalSquareIcon,
						placeholder: h.reads.intl.formatMessage(
							h.props.running || !h.props.connected ? messages.send : messages.notRunning,
						),
						disabled: !h.props.running,
						wrapperClass: 'w-full',
						size: 'medium',
						onInput: (value) => Message.UpdatedCommand({ command: String(value ?? '') }),
					}),
				),
	})
	.pipe(Component.provide(SendServerCommand.layer))
