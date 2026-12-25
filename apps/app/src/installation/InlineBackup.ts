import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { ServerBackups } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { onCore } from '../servers/onCore.ts'

const messages = defineMessages({
	warningBody: {
		id: 'content.inline-backup.warning-body',
		defaultMessage:
			'We recommend creating a backup before proceeding so you can restore your {type} if anything breaks.',
	},
	world: { id: 'content.inline-backup.world-label', defaultMessage: 'world' },
	instance: { id: 'content.inline-backup.instance-label', defaultMessage: 'instance' },
	create: { id: 'content.inline-backup.create-backup', defaultMessage: 'Create backup' },
	backingUp: { id: 'content.inline-backup.backing-up', defaultMessage: 'Creating backup...' },
	complete: {
		id: 'content.inline-backup.backup-complete',
		defaultMessage: 'Backup created successfully',
	},
	failed: {
		id: 'content.inline-backup.backup-failed',
		defaultMessage: 'Backup creation failed. You can still proceed.',
	},
	takesAWhile: {
		id: 'content.inline-backup.backup-takes-a-while',
		defaultMessage:
			'Creating a backup may take several minutes depending on the size of your server.',
	},
	inProgress: {
		id: 'content.inline-backup.backup-in-progress',
		defaultMessage:
			"A backup is in progress, it's recommended to wait for it to finish before performing this action.",
	},
	shiftHint: {
		id: 'content.inline-backup.shift-click-hint',
		defaultMessage: 'Hold Shift while clicking to skip confirmation.',
	},
})

/** What a change could break, and so what a backup keeps. */
export const Installed = Schema.TaggedUnion({
	Instance: { instanceId: Schema.String, name: Schema.String },
	Server: { coreId: Schema.String, serverId: Schema.String },
})
export type Installed = typeof Installed.Type

/** The name of an instance's next backup, one past the highest number its copies have. */
export const nextBackupName = (name: string, taken: ReadonlyArray<string>) => {
	const prefix = `${name} - Backup #`
	const numbers = taken
		.filter((each) => each.startsWith(prefix))
		.map((each) => Number.parseInt(each.slice(prefix.length), 10))
		.filter(Number.isFinite)
	return `${prefix}${Math.max(0, ...numbers) + 1}`
}

/** What a Core takes as a backup's name. */
const LONGEST_NAME = 64

const Message = UiSchema.TaggedEnum({
	ClickedCreate: {},
	Finished: { made: Schema.Boolean },
})

/** Copies an instance, or backs up a server, and answers whether that worked once it is over. */
class MakeBackup extends Command.Service<MakeBackup>()('installation/MakeBackup', {
	args: { of: Installed, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const cores = yield* Cores
			return ({ of, name }) =>
				Installed.match(of, {
					Instance: Effect.fn('MakeBackup.instance')(function* ({ instanceId, name: source }) {
						const instances = yield* engine.WatchInstances().pipe(Stream.runHead)
						yield* engine.CopyInstance({
							instanceId: uuidV4Unsafe(),
							sourceInstanceId: instanceId,
							name: nextBackupName(
								source,
								Option.getOrElse(instances, () => []).map((each) => each.name),
							),
						})
						return true
					}),
					Server: ({ coreId, serverId }) =>
						onCore(cores, coreId, (core) =>
							Effect.gen(function* () {
								const { backupId } = yield* core.CreateBackup({
									serverId,
									name: name.slice(0, LONGEST_NAME),
								})
								const ended = yield* core.WatchBackups({ serverId }).pipe(
									Stream.map(({ backups }) => backups.find(({ id }) => id === backupId)?.status),
									Stream.filter((status) => status === 'done' || status === 'error'),
									Stream.runHead,
								)
								return Option.contains(ended, 'done')
							}),
						),
				}).pipe(
					Effect.tapCause((cause) => Effect.logWarning('The backup failed', cause)),
					Effect.catchCause(() => Effect.succeed(false)),
					Effect.map((made) => Message.Finished({ made })),
				)
		}),
	)
}

const InlineBackupEvents = UiSchema.TaggedEnum({
	/** While a backup is made, the change it is for waits. */
	Busy: { busy: Schema.Boolean },
})

/** Offers a backup in a confirm window, before the change it confirms. */
export const InlineBackup = Html.component({
	name: 'InlineBackup',
	props: Schema.Struct({
		of: Installed,
		/** What a server's backup is called. An instance's is numbered after it. */
		name: Schema.String,
		/** Whether Shift skips the window this is in, which it then says. */
		shiftSkips: Schema.Boolean,
	}),
	model: Schema.Struct({ made: Schema.NullOr(Schema.Boolean) }),
	message: Message,
	events: InlineBackupEvents,
	reads: { intl: I18n },
	queries: {
		backups: {
			query: ServerBackups,
			args: ({ props: { of } }) =>
				of._tag === 'Server' ? { coreId: of.coreId, serverId: of.serverId } : undefined,
		},
	},
})
	.make({
		init: () => ({ made: null }),
		update: {
			ClickedCreate: ($) =>
				$.run(MakeBackup.make({ of: $.props.of, name: $.props.name })).emit(
					InlineBackupEvents.Busy({ busy: true }),
				),
			Finished: ($, { made }) => $.evolve({ made }).emit(InlineBackupEvents.Busy({ busy: false })),
		},
		view: (h, { made }) => {
			const t = h.reads.intl.formatMessage
			const running = h.isRunning(MakeBackup)
			const isServer = h.props.of._tag === 'Server'
			const { backups } = h.queries
			const another =
				!running &&
				AsyncResult.isSuccess(backups) &&
				backups.value.activeOperations.some(({ operationType }) => operationType === 'create')
			return h.div.class('flex flex-col gap-3').children(
				h.span
					.class('text-primary')
					.children(
						t(messages.warningBody, { type: t(isServer ? messages.world : messages.instance) }),
					),
				h.div.class('flex items-center gap-2').children(
					made === null
						? HoverTip(h, {
								key: 'create',
								text: another ? t(messages.inProgress) : undefined,
								labelled: false,
								trigger: Button(h, { disabled: running || another })
									.on('click', Message.ClickedCreate())
									.children(
										PlusIcon(h).class('size-5').attr('aria-hidden', 'true'),
										t(running ? messages.backingUp : messages.create),
									),
							})
						: made
							? h.div
									.key('made')
									.attr('role', 'status')
									.class('flex items-center gap-1.5 text-sm font-medium text-green')
									.children(CheckCircleIcon(h).class('size-5'), t(messages.complete))
							: h.div
									.key('failed')
									.attr('role', 'alert')
									.class('text-sm text-red')
									.children(t(messages.failed)),
					isServer &&
						HoverTip(h, {
							key: 'slow',
							text: t(messages.takesAWhile),
							trigger: TriangleAlertIcon(h).class(
								'size-5 shrink-0 text-orange hover:brightness-110',
							),
						}),
				),
				h.props.shiftSkips &&
					h.span.key('hint').class('text-secondary').children(t(messages.shiftHint)),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(MakeBackup.layer, ServerBackups.layer)))
