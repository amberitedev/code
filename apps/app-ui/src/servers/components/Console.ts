import { Cores } from '@amberite/client-runtime/core'
import { ServerConsole } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { detectLogLevel } from '@amberite/effect-ui/layouts/shared/console/composables/log-level'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import TerminalIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { answer, failureMessage } from '../servers.ts'

const Message = UiSchema.TaggedEnum({
	UpdatedCommand: { command: Schema.String },
	SubmittedCommand: {},
	SentCommand: {},
	FailedCommand: { message: Schema.String },
})

const LEVEL_TONES = {
	error: 'text-red',
	warn: 'text-orange',
	info: 'text-primary',
	debug: 'text-secondary',
	trace: 'text-secondary',
} as const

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
							(message) => Message.FailedCommand({ message }),
						),
					),
		),
	)
}

/** A server's console, live, newest at the bottom, with a line to send commands. */
export const Console = Html.component({
	name: 'Console',
	props: Schema.Struct({ coreId: Schema.String, serverId: Schema.String, running: Schema.Boolean }),
	model: Schema.Struct({ command: Schema.String }),
	message: Message,
	queries: {
		lines: {
			query: ServerConsole,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
	},
})
	.make({
		init: () => ({ command: '' }),
		update: {
			UpdatedCommand: ($, { command }) => $.evolve({ command }),
			SubmittedCommand: ($) =>
				$.model.command.trim() === ''
					? $.model
					: $.run(
							SendServerCommand.make({
								coreId: $.props.coreId,
								serverId: $.props.serverId,
								command: $.model.command.trim(),
							}),
						),
			SentCommand: ($) => $.evolve({ command: '' }),
			FailedCommand: ($, { message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: { title: 'Could not send the command', text: message, type: 'error' },
					}),
				),
		},
		view: (h, model) =>
			h.div.class('flex h-[32rem] flex-col gap-2').children(
				// Reversed, so the scroll stays at the newest line as lines arrive.
				h.div
					.class(
						'flex min-h-0 flex-1 flex-col-reverse overflow-y-auto rounded-xl bg-bg-raised p-4 font-mono text-sm',
					)
					.attr('role', 'log')
					.children(
						h.div.class('flex flex-col').children(
							AsyncResult.match(h.queries.lines, {
								onInitial: () => h.span.class('text-secondary').children('Connecting...'),
								onFailure: ({ cause }) =>
									h.span
										.class('text-secondary')
										.children(
											`The console is not available: ${failureMessage(Cause.squash(cause))}`,
										),
								onSuccess: ({ value }) =>
									value.length === 0
										? h.span.class('text-secondary').children('Nothing logged yet.')
										: value.map((line, index) =>
												h.span
													.key(String(index))
													.class(
														`whitespace-pre-wrap break-all ${LEVEL_TONES[detectLogLevel(line) ?? 'info']}`,
													)
													.children(line),
											),
							}),
						),
					),
				h.form
					.class('flex gap-2')
					.on('submit', Message.SubmittedCommand())
					.children(
						h.div.class('grow').children(
							Input(h, {
								key: 'command',
								value: model.command,
								icon: TerminalIcon,
								placeholder: h.props.running
									? 'Send a command'
									: 'Start the server to send commands',
								disabled: !h.props.running,
								onInput: (value) => Message.UpdatedCommand({ command: String(value ?? '') }),
							}),
						),
						Button(h, {
							nativeType: 'submit',
							disabled: !h.props.running || model.command.trim() === '',
							loading: h.isRunning(SendServerCommand),
						}).children('Send'),
					),
			),
	})
	.pipe(Component.provide(Layer.merge(ServerConsole.layer, SendServerCommand.layer)))
